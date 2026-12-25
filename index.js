function requestFailure(error) {
    const info = {};
    for (let e = error, depth = 0; e && depth < 5; e = e.cause, depth++) {
        const message = String(e.message ?? e).slice(0, 512);
        const status = Number(e.status ?? e.statusCode ?? e.response?.status ?? message.match(/(?:HTTP|status|error)\s*:?\s*([45]\d\d)\b/i)?.[1]);
        if (status >= 400 && status < 600) info.statusCode = status;
        if (/^(?:API request failed: )?Bad Request$/i.test(message)) info.statusCode ??= 400;
        const code = e.code ?? e.error?.code ?? e.response?.data?.error?.code;
        if (code === 'invalid_json') info.isInvalidJson = true;
        if (code === 'context_length_exceeded') info.isContextLimit = true;
        if (typeof e.retryable === 'boolean') info.isRetryable = e.retryable;
        if (e.name === 'AbortError') info.isCancelled = true;
        if (e.name === 'TimeoutError' || /timed? ?out/i.test(message)) info.isTimeout = true;
    }
    return info;
}
function wireText(text) {
    if (typeof text !== 'string') return text;
    if (typeof text.toWellFormed === 'function') return text.toWellFormed();
    let start = 0, output = '';
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        if (unit < 0xD800 || unit > 0xDFFF) continue;
        if (unit <= 0xDBFF && text.charCodeAt(i + 1) >= 0xDC00 && text.charCodeAt(i + 1) <= 0xDFFF) {
            i++;
            continue;
        }
        output += text.slice(start, i) + '\uFFFD';
        start = i + 1;
    }
    return start ? output + text.slice(start) : text;
}
function clipRequest(text, end, start = 0) {
    const splits = i => text.charCodeAt(i - 1) >= 0xD800 && text.charCodeAt(i - 1) <= 0xDBFF
        && text.charCodeAt(i) >= 0xDC00 && text.charCodeAt(i) <= 0xDFFF;
    return text.slice(start + Number(splits(start)), end - Number(splits(end)));
}
function wireJson(value, space) {
    return JSON.stringify(value, (_, item) => wireText(item), space);
}
function wireValue(value) {
    if (!value || typeof value !== 'object') return wireText(value);
    let out = value;
    for (const key of Object.keys(value)) {
        const next = wireValue(value[key]);
        if (next === value[key]) continue;
        if (out === value) out = Array.isArray(value) ? value.slice() : { ...value };
        out[key] = next;
    }
    return out;
}
function unsupportedOption(error, option) {
    let supported = false;
    for (let e = error, depth = 0; e && depth < 5; e = e.cause, depth++) {
        const message = String(e.message ?? e).slice(0, 512);
        const status = Number(e.status ?? e.statusCode ?? e.response?.status ?? message.match(/\b([45]\d\d)\b/)?.[1]);
        if ((status && status !== 400 && status !== 422) || e.name === 'AbortError' || e.retryable === false
            || /invalid[_ ]json|context[_ ]length|token limit|quota|authenticat|timed? ?out/i.test(String(e.code) + ' ' + message)) return false;
        if (option.test(message) && /unsupported|not supported|does not support|doesn't support|not available|not implemented|unknown (?:field|parameter)/i.test(message)) supported = true;
    }
    return supported;
}

import { slothDebug, mountSlothDebugPanel, copySlothDebugText, openSlothDebugPopup } from './slothDebug.mjs';
import { POPUP_RESULT, POPUP_TYPE, Popup } from '../../../popup.js';
import { getCurrentLocale } from '../../../i18n.js';
import { saveSettings as saveSillyTavernSettings } from '../../../../script.js';
import { ENGLISH_UI } from './i18n/en.js';
import { getMapUiDictionary, formatMapUiTemplate, prepareMapUiLocale } from './i18n/ui.mjs';
import { auditMapFacts, buildSourceFactContract } from './map-fact-audit.mjs';
import { readNotebookIndex, writeNotebookIndex, readNotebookSnapshot, writeNotebookSnapshot,
    backupLegacyNotebooks, readNotebookBackup, findExistingNotebookKeys } from './map-notebook-storage.mjs';

/*
 * 지도 — SillyTavern UI Extension
 * Universal enchanted parchment map for roleplay scenes.
 *
 * - Spell flavor remains English.
 * - UI follows SillyTavern locale; Korean, English, Japanese, Simplified/Traditional Chinese and Spanish are supported, with English fallback.
 * - Map state is stored per chat and backed up to a character-shared notebook for cross-device continuity.
 * - RP reflection uses SillyTavern extension prompt injection, not the input box.
 */

const MODULE_NAME = 'rp_map';
// Settings-only cleanup. A single coordinator coalesces checks and saves across
// extensions; no request or listener is needed once the legacy key is gone.
function registerDuplicateSettingsCleanup(host, legacyKey, currentKey, upstream = null) {
    const ctx = host?.getContext?.();
    const store = ctx?.extensionSettings;
    const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const same = (a, b) => {
        if (a === b) return true;
        if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
        if (Array.isArray(a) && a.length !== b.length) return false;
        const keys = Object.keys(a);
        return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
    };
    if (!store || !Object.hasOwn(store, legacyKey) || !record(store[legacyKey])) return;
    const existing = Object.hasOwn(store, currentKey);
    if (existing && (!record(store[currentKey]) || !same(store[legacyKey], store[currentKey]))) return;

    const event = existing ? ctx.eventTypes?.SETTINGS_LOADED : ctx.eventTypes?.SETTINGS_UPDATED;
    if (!event || !ctx.eventSource?.once || !ctx.getRequestHeaders || !ctx.saveSettingsDebounced) return;

    const symbol = Symbol.for('AmbasaS2.duplicateSettingsCleanup.v1');
    const state = globalThis[symbol] ??= { store, queues: new Map(), tail: Promise.resolve() };
    if (state.store !== store) return;
    const pair = { legacyKey, currentKey, upstream, host };
    if (state.queues.has(event)) {
        state.queues.get(event).push(pair);
        return;
    }
    const queue = [pair];
    state.queues.set(event, queue);

    const isDuplicate = (data, item) => record(data) &&
        Object.hasOwn(data, item.legacyKey) && Object.hasOwn(data, item.currentKey) &&
        record(data[item.legacyKey]) && record(data[item.currentKey]) &&
        same(data[item.legacyKey], data[item.currentKey]);

    // Include disabled and global extensions. A missing/mismatched inventory
    // or unreadable manifest cannot establish that upstream is uninstalled.
    const inventory = async host => {
        if (typeof host.getExtensionManifest !== 'function' || !Array.isArray(host.extensionNames)) return null;
        const response = await fetch('/api/extensions/discover', { cache: 'no-store' });
        if (!response.ok) return null;
        const found = await response.json();
        if (!Array.isArray(found) || !found.length ||
            found.some(entry => !entry || typeof entry.name !== 'string' || !['system', 'local', 'global'].includes(entry.type))) return null;
        const names = new Set(found.map(entry => entry.name));
        if (names.size !== found.length || names.size !== host.extensionNames.length ||
            !host.extensionNames.every(name => names.has(name))) return null;
        const entries = found.map(entry => ({ name: entry.name, manifest: host.getExtensionManifest(entry.name) }));
        return entries.every(entry => record(entry.manifest) && typeof entry.manifest.display_name === 'string' && entry.manifest.display_name.trim()) ? entries : null;
    };
    const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const repoId = homepage => {
        try {
            const url = new URL(homepage);
            if (url.hostname.toLowerCase() !== 'github.com') return '';
            return url.pathname.split('/').filter(Boolean).slice(0, 2).join('/').replace(/\.git$/i, '').toLowerCase();
        } catch { return ''; }
    };
    const upstreamAbsent = (entries, spec) => {
        if (!entries) return false;
        const aliases = spec.aliases.map(normalize);
        const matches = value => aliases.some(alias => {
            const text = normalize(value);
            return text === alias || (alias.length >= 6 && text.includes(alias));
        });
        let own = 0;
        for (const { name, manifest } of entries) {
            const repo = repoId(manifest.homePage);
            const folder = name.split('/').pop();
            if (repo === spec.ownRepo) {
                // An installation using an old upstream folder name is not
                // sufficient evidence of separation from the original.
                if (matches(folder) && normalize(folder) !== normalize(spec.ownRepo.split('/').pop())) return false;
                own++;
                continue;
            }
            if (matches(folder) || matches(manifest.display_name) || matches(repo.split('/').pop()) ||
                (spec.upstreamAuthor && normalize(manifest.author).includes(normalize(spec.upstreamAuthor)))) return false;
        }
        return own === 1;
    };

    const run = async () => {
        const candidates = queue.filter(item => isDuplicate(store, item));
        if (!candidates.length) return;
        let entries = null;
        const shared = candidates.find(item => item.upstream);
        if (shared) {
            try { entries = await inventory(shared.host); } catch { /* preserve shared keys */ }
        }
        const eligible = candidates.filter(item => !item.upstream || upstreamAbsent(entries, item.upstream));
        if (!eligible.length) return;
        const response = await fetch('/api/settings/get', {
            method: 'POST', headers: ctx.getRequestHeaders(), body: '{}', cache: 'no-store',
        });
        if (!response.ok) return;
        const saved = JSON.parse((await response.json()).settings)?.extension_settings;
        let changed = false;
        // Recheck both live and persisted values after all asynchronous work.
        for (const item of eligible) {
            if (!isDuplicate(saved, item) || !isDuplicate(store, item) ||
                !same(saved[item.legacyKey], store[item.legacyKey]) ||
                !same(saved[item.currentKey], store[item.currentKey])) continue;
            delete store[item.legacyKey];
            changed = true;
        }
        if (changed) ctx.saveSettingsDebounced();
    };
    ctx.eventSource.once(event, () => {
        // Do not delay the host's startup/save events or retry repeatedly.
        state.tail = state.tail.then(run).catch(() => { /* keep unverified settings */ });
    });
}
const cleanupExtensionHost = globalThis.SillyTavern;
if (typeof cleanupExtensionHost !== "undefined") registerDuplicateSettingsCleanup(cleanupExtensionHost, "marauders_map", "rp_map");

// Preserve legacy settings for rollback. The host loads extensions before it enables saves.
function migrateSettingsNamespace() {
    const ctx = globalThis.SillyTavern?.getContext?.();
    const store = ctx?.extensionSettings;
    const source = store?.['marauders_map'];
    const receipt = MODULE_NAME + '_migrated_v1';
    if (!store || Object.hasOwn(store, MODULE_NAME) || store[receipt] === true ||
        !source || typeof source !== 'object' || Array.isArray(source)) return;
    store[MODULE_NAME] = structuredClone(source);
    ctx.eventSource.once(ctx.eventTypes.SETTINGS_UPDATED, async () => {
        try {
            const expected = JSON.stringify(store[MODULE_NAME]);
            const response = await fetch('/api/settings/get', {
                method: 'POST', headers: ctx.getRequestHeaders(), body: '{}', cache: 'no-store',
            });
            if (!response.ok || !expected) throw new Error();
            const saved = JSON.parse((await response.json()).settings).extension_settings;
            if (JSON.stringify(saved?.[MODULE_NAME]) !== expected) throw new Error();
            store[receipt] = true;
            ctx.saveSettingsDebounced();
        } catch {
            console.warn('Map settings migration could not be verified. The original was kept.');
        }
    });
    ctx.saveSettingsDebounced();
}
migrateSettingsNamespace();

const METADATA_KEY = 'rp_map_state';
const EXTENSION_ROOT_ID = 'mma-root';
const EXTENSION_PROMPT_KEY = 'rp_map_active_context';
const FOOTSTEP_LIMIT = 10;
const FOOTSTEP_TARGET_MIN = 6;
const FOOTSTEP_REPAIR_MAX_TOKENS = 1600;
const LOCATION_ICON_REVIEW_MAX_TOKENS = 600;
const EXTENSION_VERSION = '3.2.37';
const SHARED_NOTEBOOK_KEYS = Object.freeze(['managedItems', 'footstepProfiles', 'trackedPeople', 'recommendations', 'searchResults']);
const SHARED_NOTEBOOK_MIGRATION_VERSION = 1;
const DISCOVERY_HISTORY_LIMIT = 30;
const UNCOLLECTED_RECOMMENDATION_LIMIT = 24;
const OUTPUT_MODE_CONFIGS = Object.freeze({
    basic: Object.freeze({
        key: 'basic',
        label: '기본',
        mapMaxTokens: 8000,
        locationRange: '6~9',
        situationRange: '8~12',
        detailsRange: '4~6',
        questRange: '3~5',
        discoveryRange: '5~7',
        discoveryMaxTokens: 5000,
        personSearchMaxTokens: 2500,
    }),
    saver: Object.freeze({
        key: 'saver',
        label: '절약',
        mapMaxTokens: 4000,
        locationRange: '4~7',
        situationRange: '4~10',
        detailsRange: '3~4',
        questRange: '2~3',
        discoveryRange: '3~5',
        discoveryMaxTokens: 2500,
        personSearchMaxTokens: 1500,
    }),
});
const SETTINGS_DEFAULTS = Object.freeze({
    enabled: true,
    connectionProfile: 'main',
    outputMode: 'basic',
    fontScale: 100,
    theme: 'marauder',
});

const THEME_OPTIONS = Object.freeze({
    marauder: {
        key: 'marauder',
        label: "Marauder's Map (HP AU)",
        shortLabel: "Marauder's Map",
        menuIcon: 'scroll',
        menuTitle: "Marauder's Map",
        activationVariant: 'spell',
        closeText: 'Mischief Managed.',
        idleNote: '낡은 양피지가 조용히 펼쳐집니다.',
        activateText: 'I solemnly swear that I am up to no good.',
        castingText: '잉크가 양피지에 스며드는 중...',
        completeText: '지도가 모두 그려졌습니다.',
        readyHint: '주문을 한 번 누르면 지도가 활성화됩니다.',
        loaderTitle: "Marauder's Map",
        locationInfoIcon: '🎨',
        discoveryUi: {
            icon: '🪄',
            name: 'Revelio',
            question: 'Revelio를 외울까요?',
            confirm: 'Revelio',
            loader: '지도에 감춰진 것을 드러내는 중…',
            panelTitle: 'Revelio로 드러난 것',
        },
    },
    modern: {
        key: 'modern',
        label: 'S.H.I.E.L.D. Field Locator (MCU AU)',
        shortLabel: 'S.H.I.E.L.D. LOCATOR',
        menuIcon: 'location-dot',
        menuTitle: 'S.H.I.E.L.D. Field Locator',
        activationVariant: 'warning',
        closeText: '×',
        idleNote: '내부 위협 경계가 유지되고 있습니다. 요원 신원과 임무 권한을 확인한 뒤 위치 신호망에 접속하십시오.',
        activateText: '보안 인증 후 신호망 접속',
        castingText: '요원 신원과 임무 권한을 교차 확인하는 중...',
        completeText: '인증이 완료되었습니다. 현장 위치 신호망을 개방합니다.',
        readyHint: '',
        loaderTitle: 'S.H.I.E.L.D. LOCATOR',
        locationInfoIcon: '⌖',
        discoveryUi: {
            icon: '📡',
            name: '주변 상황 탐색',
            question: '주변 상황을 탐색할까요?',
            confirm: '탐색',
            loader: '주변의 존재와 변화를 포착하는 중…',
            panelTitle: '주변에서 포착된 것',
        },
    },
    around: {
        key: 'around',
        label: 'Around',
        shortLabel: 'Around',
        menuIcon: 'location-arrow',
        menuTitle: 'Around',
        closeText: '×',
        idleNote: '',
        readyHint: '',
        activateText: '지도 열기',
        castingText: '지도를 만드는 중...',
        completeText: '지도 출력이 완료되었습니다.',
        loaderTitle: 'Around',
        locationInfoIcon: '🎨',
        discoveryUi: {
            icon: '🔎',
            name: '주변 탐색',
            question: '주변 상황을 탐색할까요?',
            confirm: '탐색',
            loader: '주변의 존재와 변화를 포착하는 중…',
            panelTitle: '주변에서 포착된 것',
        },
    },
});

const EMPTY_MEMORY = Object.freeze({
    map: null,
    // A single per-chat rollback snapshot. This is deliberately not shared
    // through the character notebook: ↩️ means the map immediately before the
    // current chat's latest map-changing refresh, never another chat's map.
    previousMap: null,
    selectedLocationId: null,
    managedItems: [],
    footstepProfiles: {},
    trackedPeople: {},
    recommendations: [],
    searchResults: [],
    discoveries: [],
    discoveryHistory: [],
    discoveryGeneratedAt: null,
    generatedAt: null,
    mapRevision: null,
    lastAction: null,
});

let spellCasting = false;
let initialized = false;
let lifecycleEnabled = true;
let initDomReadyHandler = null;
let appLifecycleHooksBound = false;
let appLifecycleHandlers = [];
let chatChangedHooked = false;
let generationPromptHooked = false;
let lastKnownChatSignature = '';
let lastKnownChatMetadata = null;
let lifecycleEpoch = 0;
let debugHookController = null;
let promptSyncTimer = null;
const pendingNotebookWrites = new Map();
const resettingNotebookKeys = new Set();
let mapResizeState = null;
// Serialize metadata writes so fast consecutive UI actions cannot finish out of order.
let saveMemoryQueue = Promise.resolve();
let saveMemorySequence = 0;
let mapRevisionSequence = 0;
// Only one map/selected-location generation may commit at a time.
let activeMapGeneration = null;
const auxiliaryJobs = new Map();
const activeMapLoaders = new Set();
let mainQuietRequestActive = false;

function beginAuxiliaryJob(kind, memory, target = '') {
    const key = kind + ':' + target;
    if (!lifecycleEnabled || resettingNotebookKeys.has(getCurrentCharacterKey()) || !getStableChatSignature()) return null;
    if (auxiliaryJobs.has(key)) {
        toast('이미 지도 정보를 읽는 중입니다.', 'info');
        return null;
    }
    const job = {
        key, memory, epoch:lifecycleEpoch, signature:getStableChatSignature(),
        metadata:safeContext()?.chatMetadata, controller:new AbortController(),
        connectionProfile:String(getSettings().connectionProfile || 'main'),
        panel:document.getElementById('mma-side-panel')?.firstElementChild || null,
    };
    auxiliaryJobs.set(key,job);
    return job;
}

function assertAuxiliaryJob(job) {
    if (!job || !lifecycleEnabled || job.epoch !== lifecycleEpoch || job.controller.signal.aborted ||
        auxiliaryJobs.get(job.key) !== job || job.signature !== getStableChatSignature() ||
        job.metadata !== safeContext()?.chatMetadata || getExistingMemory() !== job.memory)
        throw createMapGenerationCancelledError('stale auxiliary request');
}

function canShowAuxiliaryResult(job) {
    try { assertAuxiliaryJob(job); }
    catch { return false; }
    return isMapOverlayVisible() && document.getElementById('mma-side-panel')?.firstElementChild === job.panel;
}

function finishAuxiliaryJob(job) {
    if (auxiliaryJobs.get(job?.key) === job) auxiliaryJobs.delete(job.key);
}

function cancelAuxiliaryJobs(reason) {
    for (const job of auxiliaryJobs.values()) job.controller.abort(createMapGenerationCancelledError(reason));
    auxiliaryJobs.clear();
}

function hideActiveMapLoaders() {
    for (const handle of activeMapLoaders) {
        activeMapLoaders.delete(handle);
        try { void Promise.resolve(handle.hide()).catch(() => {}); } catch { /* noop */ }
    }
}

function auxiliaryRequestOptions(job, maxTokens) {
    return {maxTokens, signal:job.controller.signal, connectionProfile:job.connectionProfile};
}
let activeMapConfirmation = null;
const attachedNotebookMemories = new WeakSet();
const attachedNotebookFingerprints = new WeakMap();
const sharedNotebookMigrationSaveQueued = new WeakSet();
// Shared notebook data moves to verified server files. A synchronous in-memory
// copy remains for UI / RP prompt generation.
let notebookFilesReady = false;
let notebookAllFilesReady = false;
const loadedNotebookOwners = new Set();
let notebookFiles = Object.create(null);
let notebookFileRevisions = Object.create(null);
let notebookFileIndex = null;
let notebookStorageInit = null;
let notebookStorageNoticeShown = false;


function getStableChatSignature() {
    const ctx = safeContext();
    const id = ctx?.chatId;
    if (typeof id !== 'string' && typeof id !== 'number') return '';
    if (!String(id).trim()) return '';
    return JSON.stringify([getCurrentCharacterKey(), String(id)]);
}

function rememberCurrentChatSignature() {
    const signature = getStableChatSignature();
    lastKnownChatSignature = signature;
    lastKnownChatMetadata = safeContext()?.chatMetadata || null;
    return signature;
}

function assertChatSignatureUnchanged(startSignature, operation = 'request') {
    const endSignature = getStableChatSignature();
    if (!lifecycleEnabled || !startSignature || startSignature !== endSignature) {
        pushDebugLog(`${operation}.cancelled.chat_changed`, '요청 중 채팅이 바뀌어 결과를 저장하지 않았습니다.', {
            startChatSignature: startSignature,
            endChatSignature: endSignature,
        });
        throw createMapGenerationCancelledError('chat changed during request');
    }
}

function assertMapSnapshotUnchanged(startMap, operation = 'request', footstepSnapshot = null) {
    const currentMap = getExistingMemory()?.map;
    let changed = currentMap !== startMap;
    if (!changed && footstepSnapshot) {
        const live = currentMap?.footsteps?.find(item => String(item.id) === String(footstepSnapshot.id));
        changed = !live
            || String(live.locationId || '') !== String(footstepSnapshot.locationId || '')
            || String(live.status || '').replace(/\s+/g, ' ').trim() !== String(footstepSnapshot.status || '').replace(/\s+/g, ' ').trim();
    }
    if (!changed) return;
    pushDebugLog(`${operation}.cancelled.map_changed`, '요청 중 지도가 갱신되어 이전 지도 기준 결과를 저장하지 않았습니다.', {
        expectedFootstepId: footstepSnapshot?.id || '',
    });
    throw createMapGenerationCancelledError('map changed during request');
}

function assertMapStateUnchanged(startMap, startRevision, operation = 'request') {
    const memory = getExistingMemory();
    const currentRevision = String(memory?.mapRevision || '');
    const expectedRevision = String(startRevision || '');
    if (lifecycleEnabled && memory && memory.map === startMap && currentRevision === expectedRevision) return;
    pushDebugLog(`${operation}.cancelled.map_changed`, '요청 중 지도가 갱신되어 이전 지도 기준 결과를 저장하지 않았습니다.', {
        expectedRevision,
        currentRevision,
    });
    throw createMapGenerationCancelledError('map changed during request');
}

function createMapRevisionToken() {
    mapRevisionSequence += 1;
    return `map-${Date.now().toString(36)}-${mapRevisionSequence.toString(36)}`;
}


function serializeForDebug(value) {
    try {
        if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack };
        if (typeof value === 'string') return value;
        return JSON.parse(JSON.stringify(value));
    } catch {
        return String(value);
    }
}

function getDebugLogs() { return slothDebug.get().reverse(); }
function pushDebugLog(type, _message, data = null) { typeof slothDebug !== "undefined" && slothDebug.record(type, data); }
function clearDebugLogs() { slothDebug.clear(); }
function shouldPrintDebugToConsole() { return false; }
async function copyDebugLogsToClipboard() {
    const text = slothDebug.dump();
    const copied = await copySlothDebugText(text);
    if (copied) toast('디버그 로그를 복사했습니다.', 'success');
    else {
        void openSlothDebugPopup(slothDebug,{getPopup:()=>({Popup,POPUP_TYPE}),getLocale:()=>getCurrentLocale(),initialCopyText:text})
            .catch(error=>slothDebug.error('debug.popup.failed',error));
        toast('자동 복사가 막혔습니다. 로그를 직접 복사해주세요.', 'warning');
    }
}
function setupDebugHooks() {
    if (debugHookController) return;
    debugHookController = new AbortController();
    const { signal } = debugHookController;
    window.addEventListener('pagehide', () => {
        cancelActiveMapGeneration('page hidden');
        cancelAuxiliaryJobs('page hidden');
        hideActiveMapLoaders();
        if (mapResizeState) endMapResize();
    }, { signal });
    (window.visualViewport || window).addEventListener('resize', () => {
        if (!isMapOverlayVisible()) return;
        const canvas = document.getElementById('mma-map-canvas');
        if (canvas && !mapResizeState && canvas.dataset.mmaUserResized === 'true') {
            const rect = canvas.getBoundingClientRect();
            const max = Math.max(240, Math.round(getViewportHeight() - rect.top - 18));
            if (rect.height > max) applyMapCanvasHeight(canvas, max, max, rememberMapCanvasBaseHeight(canvas, rect));
        }
        if (canvas && !mapResizeState) queueMapMarkerLayout(canvas);
    }, { signal });
}

function setupOverlayDebugObserver() {
    // Quiet runtime: no DOM-wide debug observer. The map works without this observer.
    return;
}


// SillyTavern's UI language is the source of truth; no separate map-language setting.
const mapLocaleObservers = new Map();

function isKoreanMapLocale() {
    return /^ko(?:[-_]|$)/i.test(String(getCurrentLocale() || 'ko-kr'));
}

function getMapNarrativeLanguage() {
    const locale = String(getCurrentLocale() || 'en').toLowerCase();
    const languageCode = locale.split(/[-_]/)[0] || 'en';
    if (/^zh[-_]tw/.test(locale)) return 'Traditional Chinese';
    if (/^zh[-_]cn/.test(locale)) return 'Simplified Chinese';
    try {
        return new Intl.DisplayNames(['en'], { type: 'language' }).of(languageCode) || 'English';
    } catch {
        return ({ ko: 'Korean', en: 'English', ja: 'Japanese', zh: 'Chinese', fr: 'French', es: 'Spanish', de: 'German', ru: 'Russian' })[languageCode] || 'English';
    }
}

function localizeMapUiText(input) {
    if (isKoreanMapLocale() || typeof input !== 'string' || !/[가-힣]/u.test(input)) return input;
    const plain = input.trim();
    let translated = getMapUiDictionary(getCurrentLocale(), ENGLISH_UI)[plain] || ENGLISH_UI[plain];
    if (!translated) {
        let match = plain.match(/^신뢰도\s+(.+)$/u);
        if (match) translated = mapUiFormat('confidence', localizeMapUiText(match[1]));
        match = plain.match(/^마지막 확인\s+(.+)$/u);
        if (match) translated = mapUiFormat('lastChecked', match[1]);
        match = plain.match(/^(\d+)개의 발견이 현재 지도에 표시됩니다\.$/u);
        if (match) translated = mapUiFormat('discoveries', match[1]);
        match = plain.match(/^(.+)\s+목록으로 돌아가기$/u);
        if (match) translated = mapUiFormat('backList', localizeMapUiText(match[1]));
        match = plain.match(/^👣\s*(.+)의 현재 상태$/u);
        if (match) translated = mapUiFormat('currentStatus', match[1]);
        match = plain.match(/^(\d+)개$/u);
        if (match) translated = mapUiFormat('count', match[1]);
        match = plain.match(/^📍\s*(.+)\s+전체$/u);
        if (match) translated = mapUiFormat('entireLocation', match[1]);
        match = plain.match(/^(\d+)개\s*·$/u);
        if (match) translated = mapUiFormat('countDot', match[1]);
    }
    if (!translated) {
        // Dynamic toast messages are assembled from smaller, user-facing labels.
        const pieces = input.split(/(\n)/);
        if (pieces.length > 1) {
            const out = pieces.map(piece => piece === '\n' ? piece : localizeMapUiText(piece)).join('');
            if (out !== input) return out;
        }
        const failure = plain.match(/^지도 생성 실패:\s*(.*)$/u);
        if (failure) translated = mapUiFormat('failure', localizeMapUiText(failure[1]));
    }
    return translated ? input.replace(plain, () => translated) : input;
}

function mapUiFormat(key, ...values) {
    return formatMapUiTemplate(getCurrentLocale() || 'ko', key, ...values);
}

const MAP_UI_TEXT_EXCLUSIONS = 'script, style, pre, code, [data-mma-no-translate], .mma-place-card .mma-place-header strong, .mma-world-summary, .mma-region, .mma-person-signal-summary, .mma-node-label, .mma-footstep em';
const MAP_UI_ATTRIBUTES = ['title', 'aria-label', 'placeholder'];

function localizeMapUiNode(node, attr = null, applied = null) {
    const element = attr ? node : node.parentElement;
    if (!element || element.closest(attr
        ? '[data-mma-no-translate], .mma-node, .mma-footstep, .mma-discovery-marker'
        : MAP_UI_TEXT_EXCLUSIONS)) return;
    const previous = attr ? element.getAttribute(attr) : node.nodeValue;
    if (previous == null) return;
    const key = attr || 'text';
    if (applied?.get(node)?.[key] === previous) return;
    const next = localizeMapUiText(previous);
    if (next === previous) return;
    if (applied) {
        const values = applied.get(node) || {};
        values[key] = next;
        applied.set(node, values);
    }
    if (attr) element.setAttribute(attr, next);
    else node.nodeValue = next;
}

function localizeMapUiTree(root, applied = null) {
    if (!root || isKoreanMapLocale()) return;
    if (root.nodeType === Node.TEXT_NODE) {
        localizeMapUiNode(root, null, applied);
        return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) localizeMapUiNode(walker.currentNode, null, applied);
    for (const element of [root, ...root.querySelectorAll('[title], [aria-label], [placeholder]')]) {
        for (const attr of MAP_UI_ATTRIBUTES) {
            if (element.hasAttribute(attr)) localizeMapUiNode(element, attr, applied);
        }
    }
}

function observeMapUiLocale(root) {
    if (isKoreanMapLocale() || !root || mapLocaleObservers.has(root)) return;
    const applied = new WeakMap();
    localizeMapUiTree(root, applied);
    const observer = new MutationObserver(records => {
        if (!root.isConnected || mapLocaleObservers.get(root) !== observer || isKoreanMapLocale()) return;
        const additions = new Set();
        for (const record of records) {
            if (record.type === 'childList') {
                for (const node of record.addedNodes) if (root.contains(node)) additions.add(node);
            }
        }
        for (const node of additions) {
            let covered = false;
            for (let parent = node.parentNode; parent && parent !== root; parent = parent.parentNode) {
                if (additions.has(parent)) { covered = true; break; }
            }
            if (!covered) localizeMapUiTree(node, applied);
        }
        const checked = new Map();
        for (const record of records) {
            if (!root.contains(record.target) || (record.type !== 'characterData' && record.type !== 'attributes')) continue;
            const attr = record.type === 'attributes' ? record.attributeName : null;
            const keys = checked.get(record.target) ?? new Set();
            if (keys.has(attr)) continue;
            keys.add(attr);
            checked.set(record.target, keys);
            localizeMapUiNode(record.target, attr, applied);
        }
    });
    observer.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: MAP_UI_ATTRIBUTES,
    });
    mapLocaleObservers.set(root, observer);
}

function stopMapUiLocaleObservers() {
    for (const observer of mapLocaleObservers.values()) observer.disconnect();
    mapLocaleObservers.clear();
}

function stContext() {
    if (!globalThis.SillyTavern?.getContext) {
        throw new Error('SillyTavern.getContext()를 찾을 수 없습니다.');
    }
    return globalThis.SillyTavern.getContext();
}

function safeContext() {
    try {
        if (!globalThis.SillyTavern?.getContext) return null;
        return globalThis.SillyTavern.getContext() || null;
    } catch {
        return null;
    }
}

function isContextReady() {
    const ctx = safeContext();
    return Boolean(ctx && document.body);
}

function clone(value) {
    if (typeof structuredClone === 'function') return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
}

function nowStamp() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatCompactMapTime(value) {
    const text = String(value || '').trim();
    const match = text.match(/^\d{4}-(\d{2})-(\d{2})\s+(\d{2}:\d{2})/);
    return match ? `${match[1]}.${match[2]} ${match[3]}` : text;
}

function getSettings() {
    const ctx = stContext();
    if (!ctx.extensionSettings) ctx.extensionSettings = {};
    if (!ctx.extensionSettings[MODULE_NAME]) ctx.extensionSettings[MODULE_NAME] = clone(SETTINGS_DEFAULTS);
    const settings = ctx.extensionSettings[MODULE_NAME];
    for (const [key, value] of Object.entries(SETTINGS_DEFAULTS)) {
        if (!Object.hasOwn(settings, key)) settings[key] = value;
    }
    return settings;
}

function getNotebookStore(settings = getSettings()) {
    return notebookFilesReady ? notebookFiles : (settings.characterNotebooks || {});
}

function savedNotebookStoreIsValid(value) {
    return value && typeof value === 'object' && !Array.isArray(value);
}

function notebooksEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

// Keep file I/O bounded for users with dozens of characters: sequential
// per-key operations but up to four independent owners at a time.
async function mapNotebookBatches(keys, task, batchSize = 4) {
    const out = [];
    for (let i = 0; i < keys.length; i += batchSize) {
        out.push(...await Promise.all(keys.slice(i, i + batchSize).map(task)));
    }
    return out;
}

async function readPersistedNotebookSettings() {
    const ctx = stContext();
    const response = await fetch('/api/settings/get', {
        method: 'POST', headers: ctx.getRequestHeaders(), body: '{}', cache: 'no-store',
    });
    if (!response.ok) throw new Error('지도 설정 저장 확인 실패 (HTTP ' + response.status + ')');
    const result = await response.json();
    const settings = typeof result.settings === 'string' ? JSON.parse(result.settings) : result.settings;
    return settings?.extension_settings?.[MODULE_NAME] || null;
}

// SillyTavern may defer saveSettings() during startup or connection-profile
// transitions. Its returned promise does NOT guarantee an on-disk write.
// Verify the persisted state, allowing a bounded deferred-save window while
// refusing to overwrite a changed legacy source or another migration marker.
async function verifyNotebookSettingsCleanup(legacy, backup) {
    const retryDelays = [0, 150, 350, 700, 1200, 1800];
    let lastState = '';
    for (let attempt = 0; attempt < retryDelays.length; attempt++) {
        if (attempt > 0) {
            await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
            const current = getSettings();
            if (current.notebookStorage?.backup !== backup || current.characterNotebooks) {
                throw new Error('지도 공용 수첩 설정이 이전 중 변경되었습니다. 자동 저장을 중단했습니다.');
            }
            await saveSillyTavernSettings();
        }
        const persisted = await readPersistedNotebookSettings();
        const storedLegacy = persisted?.characterNotebooks;
        const legacyCount = storedLegacy && typeof storedLegacy === 'object' && !Array.isArray(storedLegacy)
            ? Object.keys(storedLegacy).length : 0;
        const marker = persisted?.notebookStorage;
        if (persisted && !legacyCount && marker?.format === 'server-files-v1' && marker.backup === backup) {
            return true;
        }
        // These are actual divergent writes, not merely delayed settings
        // persistence. Do not retry an overwrite of changed user data.
        if (legacyCount && !notebooksEqual(storedLegacy, legacy)) {
            throw new Error('settings.json의 기존 수첩 내용이 이전 중 변경되었습니다. 자동 덮어쓰기를 중단했습니다.');
        }
        if (marker?.format === 'server-files-v1' && marker.backup !== backup) {
            throw new Error('settings.json에 다른 공용 수첩 이전 기록이 있습니다. 자동 덮어쓰기를 중단했습니다.');
        }
        lastState = 'legacy=' + legacyCount + ', marker=' + String(marker?.format || 'none');
    }
    throw new Error('settings.json 저장이 지연되거나 확인되지 않았습니다 (' + lastState + '). 기존 자료를 유지합니다.');
}

// Resolve old lossy owner keys only when exactly one currently known owner
// matches. Never distribute an ambiguous notebook to multiple characters.
function knownNotebookIdentities(ctx) {
    const characters = Array.isArray(ctx?.characters) ? ctx.characters : [];
    const groups = Array.isArray(ctx?.groups) ? ctx.groups : [];
    return [
        ...characters.filter(character => character?.avatar).map(character => ({
            key: getCharacterKeyForRecord(character),
            legacy: getLegacyCharacterKeyForRecord(character),
        })),
        ...groups.filter(group => group?.id != null).map(group => ({
            key: stableOwnerKey('group', String(group.id)),
            legacy: getLegacyCharacterKeyForRecord(null, group.name || String(group.id)),
        })),
    ];
}

async function initializeNotebookStorage() {
    if (notebookAllFilesReady) return true;
    const wasReady = notebookFilesReady;
    const settings = getSettings();
    const legacy = settings.characterNotebooks || {};
    if (!savedNotebookStoreIsValid(legacy)) throw new Error('기존 지도 공용 수첩 데이터가 올바르지 않습니다.');
    const marker = settings.notebookStorage;
    const completed = marker?.format === 'server-files-v1';
    const ctx = stContext();
    let index = await readNotebookIndex(ctx);
    const legacyKeys = Object.keys(legacy);
    if (!index) {
        // Even an empty file-backed store has an explicit index. A missing
        // index after migration must be diagnosed, not mistaken for reset.
        if (completed)
            throw new Error('지도 공용 수첩 인덱스 파일이 사라졌습니다. 자동 재생성을 중단했습니다.');
        if (legacyKeys.length) {
            const backup = await backupLegacyNotebooks(legacy, ctx);
            await mapNotebookBatches(legacyKeys,async key=>{
                const existing = await readNotebookSnapshot(key, ctx);
                if (existing && !notebooksEqual(existing.notebook, legacy[key]))
                    throw new Error('기존 수첩과 저장 파일 충돌: ' + key);
                if (!existing) await writeNotebookSnapshot(key, legacy[key], 0, ctx);
            },3);
            index = await writeNotebookIndex(legacyKeys, backup, ctx);
        } else {
            index = await writeNotebookIndex([], '', ctx);
        }
    } else if (legacyKeys.length) {
        const missing = legacyKeys.filter(key => !index.keys.includes(key));
        if (missing.length) {
            if (completed)
                throw new Error('파일 인덱스에 없는 지도 수첩이 설정에 있습니다. 다른 기기를 확인해 주세요.');
            const backup = await backupLegacyNotebooks(legacy, ctx);
            await mapNotebookBatches(missing,async key=>{
                const existing = await readNotebookSnapshot(key, ctx);
                if (existing && !notebooksEqual(existing.notebook, legacy[key]))
                    throw new Error('기존 수첩과 저장 파일 충돌: ' + key);
                if (!existing) await writeNotebookSnapshot(key, legacy[key], 0, ctx);
            },3);
            index = await writeNotebookIndex([...index.keys,...missing],backup,ctx);
        }
    }
    const identities = knownNotebookIdentities(ctx);
    const recognizedKeys = identities.flatMap(item => [item.key, item.legacy]).filter(key => !index.keys.includes(key));
    if (recognizedKeys.length) {
        const recovered = await findExistingNotebookKeys(recognizedKeys, ctx);
        if (recovered.length) index = await writeNotebookIndex([...index.keys, ...recovered], index.backup, ctx);
    }
    const cache = Object.create(null);
    const revisions = Object.create(null);
    const snapshots = await mapNotebookBatches(index.keys, async key=>{
        const stored = await readNotebookSnapshot(key, ctx);
        if (!stored) throw new Error('지도 공용 수첩 파일 누락: ' + key);
        if (!completed && Object.hasOwn(legacy,key) && !notebooksEqual(legacy[key], stored.notebook))
            throw new Error('기존 수첩과 저장 파일이 다릅니다. 이전을 중단했습니다: ' + key);
        const resetToken=String(settings.characterNotebookResets?.[key] || '');
        if (resetToken && String(stored.notebook.resetToken || '') !== resetToken)
            throw new Error('지도 수첩 초기화 기록과 저장 파일의 버전이 다릅니다: '+key);
        return {key,stored};
    });
    for (const {key,stored} of snapshots) {
        cache[key]=stored.notebook;
        revisions[key]=stored.revision;
    }
    // Complete every file and immutable-backup verification before marking
    // the cache ready. A failed read is not an empty or usable notebook store.
    if (legacyKeys.length) {
        if (!index.backup) throw new Error('원본 백업이 없어 기존 설정을 유지합니다.');
        const originalBackup = await readNotebookBackup(index.backup,ctx);
        if (!notebooksEqual(legacy,originalBackup))
            throw new Error('원본 백업 검증 실패. 기존 설정을 유지합니다.');
        for (const key of legacyKeys) {
            if (!index.keys.includes(key) || !Object.hasOwn(cache,key))
                throw new Error('수첩 파일 누락, 기존 설정 유지: '+key);
        }
    }
    // Preserve the old files and their index entries as recovery originals.
    // Copy only an unambiguous owner once; an existing v2 file (including a
    // reset tombstone) is always authoritative and must never be overwritten.
    const legacyOwners = new Map();
    for (const identity of identities) {
        const owners = legacyOwners.get(identity.legacy) || new Set();
        owners.add(identity.key);
        legacyOwners.set(identity.legacy, owners);
    }
    const ambiguousLegacyKeys = [...new Set([...(index.ambiguousLegacyKeys || []), ...[...legacyOwners].filter(([key,owners])=>owners.size > 1 && cache[key]).map(([key])=>key)])];
    const quarantined = new Set(ambiguousLegacyKeys);
    const migrated = [];
    for (const {key,legacy: oldKey} of identities) {
        if (quarantined.has(oldKey) || legacyOwners.get(oldKey)?.size !== 1 || !cache[oldKey] || cache[key]) continue;
        const source = clone(cache[oldKey]);
        const existing = await readNotebookSnapshot(key, ctx);
        if (existing) {
            cache[key] = existing.notebook;
            revisions[key] = existing.revision;
        } else {
            revisions[key] = await writeNotebookSnapshot(key, source, 0, ctx);
            cache[key] = source;
        }
        migrated.push(key);
    }
    if (migrated.length || ambiguousLegacyKeys.length !== (index.ambiguousLegacyKeys || []).length) index = await writeNotebookIndex([...index.keys,...migrated],index.backup,ctx,{ambiguousLegacyKeys});
    notebookFiles=cache;
    notebookFileRevisions=revisions;
    notebookFileIndex=index;
    notebookFilesReady=true;
    settings.notebookStorage={format:'server-files-v1',backup:index.backup,cleared:index.keys.length===0};
    if (legacyKeys.length) {
        delete settings.characterNotebooks;
        try {
            await saveSillyTavernSettings();
            await verifyNotebookSettingsCleanup(legacy, index.backup);
            pushDebugLog('notebook.storage.migrated','캐릭터 공용 수첩의 파일 이전을 검증했습니다.',{
                characters:index.keys.length,backup:index.backup});
        } catch (error) {
            // Do not allow writes until it is known whether settings cleanup
            // reached disk. The original, verified backup and new files stay.
            notebookFilesReady=false;
            settings.characterNotebooks=legacy;
            throw new Error('공용 수첩 이전 후 settings.json 저장 검증 실패: '+String(error));
        }
    } else if (!completed) {
        saveSettings();
    }
    notebookAllFilesReady=true;
    const memory=lifecycleEnabled ? getExistingMemory() : null;
    if (memory && (!wasReady || !attachedNotebookMemories.has(memory))) {
        attachedNotebookMemories.delete(memory);
        attachCharacterNotebook(memory);
    }
    if (lifecycleEnabled) syncExtensionPrompt({createMemory:false,preferAttached:true});
    return true;
}

// Ordinary RP/UI access loads one owner. The original all-owner path remains
// for actual legacy migration, recovery, and the explicit reset selector.
async function initializeNotebookOwner(key) {
    const settings = getSettings();
    const legacy = settings.characterNotebooks || {};
    if (!savedNotebookStoreIsValid(legacy)) throw Error('Invalid legacy notebook store');
    if (settings.notebookStorage?.format !== 'server-files-v1' || Object.keys(legacy).length) {
        return initializeNotebookStorage();
    }
    const ctx = stContext();
    let index = notebookFileIndex || await readNotebookIndex(ctx);
    if (!index) throw Error('지도 공용 수첩 인덱스 파일이 사라졌습니다. 자동 재생성을 중단했습니다.');
    const stored = await readNotebookSnapshot(key, ctx);
    if (!stored && index.keys.includes(key)) throw Error('지도 공용 수첩 파일 누락: ' + key);
    if (!stored) {
        // Only an actual legacy file for this owner needs full recovery.
        const identities = knownNotebookIdentities(ctx);
        const oldKey = identities.find(item => item.key === key)?.legacy;
        if (oldKey && oldKey !== key && !index.ambiguousLegacyKeys?.includes(oldKey)
            && (index.keys.includes(oldKey) || (await findExistingNotebookKeys([oldKey], ctx)).length)) {
            return initializeNotebookStorage();
        }
    } else {
        const resetToken = String(settings.characterNotebookResets?.[key] || '');
        if (resetToken && String(stored.notebook.resetToken || '') !== resetToken)
            throw Error('지도 수첩 초기화 기록과 저장 파일의 버전이 다릅니다: ' + key);
        if (!index.keys.includes(key)) index = await writeNotebookIndex([...index.keys, key], index.backup, ctx);
        notebookFiles[key] = stored.notebook;
        notebookFileRevisions[key] = stored.revision;
    }
    notebookFileIndex = index;
    notebookFilesReady = true;
    loadedNotebookOwners.add(key);
    const memory = lifecycleEnabled && getCurrentCharacterKey() === key ? getExistingMemory() : null;
    if (memory && !attachedNotebookMemories.has(memory)) attachCharacterNotebook(memory);
    return true;
}

function ensureNotebookStorage(key = null) {
    if (notebookStorageInit) return notebookStorageInit.then(() => ensureNotebookStorage(key));
    if (notebookFilesReady && (notebookAllFilesReady || (key && loadedNotebookOwners.has(key)))) return Promise.resolve(true);
    const run = (key ? initializeNotebookOwner(key) : initializeNotebookStorage()).catch(error => {
        if (!notebookStorageNoticeShown) {
            notebookStorageNoticeShown=true;
            console.error('[MarauderMap] Notebook storage unavailable:',error);
            toast('지도 공용 수첩 저장소를 확인하지 못했습니다. 기존 데이터를 보호하기 위해 저장을 중단했습니다.','error');
        }
        throw error;
    }).finally(() => {
        if (notebookStorageInit === run) notebookStorageInit = null;
    });
    notebookStorageInit = run;
    return run;
}

async function writeCurrentNotebookFile(key) {
    if (!notebookFilesReady) throw Error('지도 공용 수첩 파일 저장소가 준비되지 않았습니다.');
    const snapshot=notebookFiles[key];
    if (!snapshot) return false;
    const revision=await writeNotebookSnapshot(key,snapshot,notebookFileRevisions[key] || 0,stContext(),{
        recoverable:true, ...(pendingNotebookWrites.has(key) ? {expectedNotebook:pendingNotebookWrites.get(key)} : {}),
        onRecovery:path=>pushDebugLog('notebook.recovery.saved','Verified recovery file: '+path),
    });
    notebookFileRevisions[key]=revision;
    if (!notebookFileIndex.keys.includes(key)) {
        notebookFileIndex=await writeNotebookIndex([...notebookFileIndex.keys,key],
            notebookFileIndex.backup,stContext());
        getSettings().notebookStorage.cleared=false;
        saveSettings();
    }
    return true;
}

function saveSettings() {
    try {
        const ctx = stContext();
        if (typeof ctx?.saveSettingsDebounced === 'function') {
            ctx.saveSettingsDebounced();
        } else if (typeof globalThis.saveSettingsDebounced === 'function') {
            globalThis.saveSettingsDebounced();
        }
    } catch (error) {
        console.warn('[MarauderMap] 설정 저장 실패:', error);
    }
}

function normalizeFontScale(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 13;

    // Backward compatibility: older versions stored this as a percentage
    // such as 75, 100, or 115. New UI stores the visible font size in px.
    const px = number > 40 ? (number / 100) * 13 : number;
    return Math.min(24, Math.max(10, Math.round(px)));
}

function applyFontScale() {
    let px = 13;
    try {
        px = normalizeFontScale(getSettings().fontScale);
    } catch {
        px = 13;
    }
    const root = document.getElementById(EXTENSION_ROOT_ID);
    const windowEl = document.getElementById('mma-window');
    const value = String(px / 13);
    root?.style.setProperty('--mma-font-scale', value);
    windowEl?.style.setProperty('--mma-font-scale', value);
    const canvas = document.getElementById('mma-map-canvas');
    if (canvas && isMapOverlayVisible()) queueMapMarkerLayout(canvas, true);
}


function normalizeTheme(value) {
    if (value === 'bonbon') return 'around';
    return Object.hasOwn(THEME_OPTIONS, value) ? value : 'marauder';
}

function getThemeKey() {
    try {
        const settings = getSettings();
        const theme = normalizeTheme(settings.theme);
        if (settings.theme === 'bonbon') {
            settings.theme = theme;
            saveSettings();
        }
        return theme;
    } catch {
        return 'marauder';
    }
}

function getThemeConfig() {
    return THEME_OPTIONS[getThemeKey()] || THEME_OPTIONS.marauder;
}

function normalizeOutputMode(value) {
    return Object.hasOwn(OUTPUT_MODE_CONFIGS, value) ? value : 'basic';
}

function getOutputModeKey() {
    try {
        const settings = getSettings();
        settings.outputMode = normalizeOutputMode(settings.outputMode);
        return settings.outputMode;
    } catch {
        return 'basic';
    }
}

function getOutputModeConfig() {
    return OUTPUT_MODE_CONFIGS[getOutputModeKey()] || OUTPUT_MODE_CONFIGS.basic;
}

function getDiscoveryUiConfig() {
    return getThemeConfig().discoveryUi || THEME_OPTIONS.marauder.discoveryUi;
}
function getMapActivationCompleteText() {
    const theme = getThemeConfig();
    return theme.completeText || '지도가 모두 그려졌습니다.';
}


function mapControlIcon(name, fallback = '') {
    return `<span class="mma-control-icon" aria-hidden="true"><i class="fa-solid fa-${name}"></i><span class="mma-control-fallback">${fallback}</span></span>`;
}

async function loadMapControlFont() {
    try {
        if (!document.fonts) return;
        const epoch = lifecycleEpoch;
        const faces = await document.fonts.load('900 1em "Font Awesome 6 Free"', '\uf05b');
        if (!lifecycleEnabled || epoch !== lifecycleEpoch) return;
        document.body.classList.toggle('mma-control-font-ready', faces.some(face => face.status === 'loaded'));
    } catch { /* Keep the visible fallback if the host font is unavailable. */ }
}

function getExtensionMenuIconClass() {
    return `fa-solid fa-${getThemeConfig().menuIcon} extensionsMenuExtensionButton`;
}

function refreshExtensionsMenuButton() {
    const button = document.getElementById('mma-extension-menu-button');
    if (!button) return;
    button.title = getThemeConfig().menuTitle || getThemeConfig().shortLabel;
    const icon = button.querySelector('.extensionsMenuExtensionButton');
    const iconClass = getExtensionMenuIconClass();
    if (icon && icon.className !== iconClass) icon.className = iconClass;
}


// Keep the original inline font protection for the two themed maps. Observe
// only the changed nodes; Bonbon intentionally inherits the SillyTavern font.
const MARAUDER_SERIF_FONT = "Georgia, 'Times New Roman', serif";
const MARAUDER_SERIF_TARGETS = '.mma-brand, .mma-managed-button, .mma-spell-button, .mma-spell-button span';
const SHIELD_SANS_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Pretendard', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
const SHIELD_SANS_TARGETS = 'div, span, section, article, header, footer, main, aside, nav, p, ul, ol, li, h1, h2, h3, h4, h5, h6, b, strong, small, em, label, summary, button, input, select, option, textarea';
const SHIELD_ICON_TARGETS = 'i, svg, .fa, .fas, .far, .fab, .fa-solid, .fa-regular, .fa-brands';
const SHIELD_ICON_CLASSES = ['fa', 'fas', 'far', 'fab', 'fa-solid', 'fa-regular', 'fa-brands'];
const protectedOriginalFonts = new Map();
let marauderSerifObserver = null;
let protectedFontRoot = null;
let protectedFontTheme = '';

function sameProtectedFontFamily(a, b) {
    const normalize = value => String(value || '').replace(/['"]/g, '').replace(/\s+/g, '').toLowerCase();
    return normalize(a) === normalize(b);
}

function getProtectedMapFontTheme(root) {
    if (root?.classList.contains('mma-theme-marauder')) return 'marauder';
    return '';
}

function restoreProtectedMapFont(element) {
    const original = protectedOriginalFonts.get(element);
    if (!original) return;
    protectedOriginalFonts.delete(element);
    if (sameProtectedFontFamily(element.style.getPropertyValue('font-family'), original.font)
        && element.style.getPropertyPriority('font-family') === 'important') {
        if (original.value) element.style.setProperty('font-family', original.value, original.priority);
        else element.style.removeProperty('font-family');
    }
}

function syncProtectedMapFontElement(element, root, theme) {
    if (element.nodeType !== Node.ELEMENT_NODE || !root.contains(element)) return;
    const eligible = theme === 'modern'
        ? element === root || (element.matches(SHIELD_SANS_TARGETS) && !element.closest(SHIELD_ICON_TARGETS))
        : element.matches(MARAUDER_SERIF_TARGETS);
    if (!eligible) {
        restoreProtectedMapFont(element);
        return;
    }
    const font = theme === 'modern' ? SHIELD_SANS_FONT : MARAUDER_SERIF_FONT;
    const value = element.style.getPropertyValue('font-family');
    const priority = element.style.getPropertyPriority('font-family');
    // Non-font style changes and our own observer records stop here.
    if (sameProtectedFontFamily(value, font) && priority === 'important') return;
    if (!protectedOriginalFonts.has(element)) protectedOriginalFonts.set(element, { value, priority, font });
    element.style.setProperty('font-family', font, 'important');
}

function syncProtectedMapFontTree(node, root, theme) {
    if (node.nodeType !== Node.ELEMENT_NODE || !root.contains(node)) return;
    syncProtectedMapFontElement(node, root, theme);
    const targets = theme === 'modern' ? SHIELD_SANS_TARGETS : MARAUDER_SERIF_TARGETS;
    // On class removal, previously protected descendants may no longer match.
    for (const element of node.querySelectorAll(targets)) syncProtectedMapFontElement(element, root, theme);
}

function stopMarauderSerifProtection() {
    marauderSerifObserver?.disconnect();
    marauderSerifObserver = null;
    protectedFontRoot = null;
    protectedFontTheme = '';
    for (const element of protectedOriginalFonts.keys()) restoreProtectedMapFont(element);
}

function startMarauderSerifProtection() {
    const root = document.getElementById('mma-window');
    const theme = getProtectedMapFontTheme(root);
    if (!isMapOverlayVisible() || !root || !theme) {
        if (marauderSerifObserver) stopMarauderSerifProtection();
        return;
    }
    if (marauderSerifObserver && protectedFontRoot === root && protectedFontTheme === theme) return;
    stopMarauderSerifProtection();
    protectedFontRoot = root;
    protectedFontTheme = theme;
    syncProtectedMapFontTree(root, root, theme);
    const observer = new MutationObserver(records => {
        if (marauderSerifObserver !== observer || !isMapOverlayVisible()) return;
        if (getProtectedMapFontTheme(root) !== theme) {
            startMarauderSerifProtection();
            return;
        }
        const checkedStyles = new Set();
        for (const record of records) {
            if (!root.contains(record.target)) continue;
            if (record.type === 'childList') {
                for (const node of record.removedNodes) {
                    if (node.nodeType !== Node.ELEMENT_NODE || root.contains(node)) continue;
                    // Release only this detached branch, not the entire font map.
                    restoreProtectedMapFont(node);
                    for (const child of node.querySelectorAll('*')) restoreProtectedMapFont(child);
                }
                for (const node of record.addedNodes) syncProtectedMapFontTree(node, root, theme);
            } else if (record.attributeName === 'style') {
                // All records read the final inline style. One check per target
                // per delivery is enough, including our own repair records.
                if (checkedStyles.has(record.target)) continue;
                checkedStyles.add(record.target);
                syncProtectedMapFontElement(record.target, root, theme);
            } else if (record.attributeName === 'class') {
                const element = record.target;
                const before = new Set(String(record.oldValue || '').split(/\s+/));
                const changed = name => before.has(name) !== element.classList.contains(name);
                if (theme === 'modern') {
                    if (SHIELD_ICON_CLASSES.some(changed)) syncProtectedMapFontTree(element, root, theme);
                } else if (changed('mma-spell-button')) {
                    syncProtectedMapFontElement(element, root, theme);
                    for (const child of element.querySelectorAll('span')) syncProtectedMapFontElement(child, root, theme);
                } else if (changed('mma-brand') || changed('mma-managed-button')) {
                    syncProtectedMapFontElement(element, root, theme);
                }
            }
        }
    });
    marauderSerifObserver = observer;
    observer.observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeOldValue: true,
        attributeFilter: ['class', 'style'],
    });
}

function applyThemeClass() {
    const theme = getThemeKey();
    const root = document.getElementById(EXTENSION_ROOT_ID);
    const windowEl = document.getElementById('mma-window');
    [root, windowEl].filter(Boolean).forEach(el => {
        el.classList.remove('mma-theme-bonbon');
        for (const key of Object.keys(THEME_OPTIONS)) {
            el.classList.toggle(`mma-theme-${key}`, theme === key);
        }
        el.dataset.mmaTheme = theme;
    });
    startMarauderSerifProtection();
}

function setTheme(value, rerender = false) {
    const settings = getSettings();
    settings.theme = normalizeTheme(value);
    saveSettings();
    applyThemeClass();
    refreshExtensionsMenuButton();
    if (rerender) renderSpellScreen();
}

function isModernTheme() {
    return getThemeKey() === 'modern';
}

function isBonbonTheme() {
    return getThemeKey() === 'bonbon';
}

function isMarauderTheme() {
    return getThemeKey() === 'marauder';
}

function getLegacyCharacterKeyForRecord(character, fallback = 'default-character') {
    const source = String(character?.avatar || character?.name || fallback || 'default-character');
    const comparable = source.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    if (/[a-z0-9가-힣]/i.test(comparable)) return safeId(source, 'character');
    return 'character-u-' + Array.from(source.normalize('NFC'), ch => ch.codePointAt(0).toString(16)).join('-');
}

// Encode the exact owner identity (including case, spaces and Unicode).
// The storage module hashes this key only for its ASCII on-disk filename.
function stableOwnerKey(kind, source) {
    return kind + '-v2-' + Array.from(String(source), ch => ch.codePointAt(0).toString(16)).join('-');
}

function getCharacterKeyForRecord(character, fallback = 'default-character') {
    return stableOwnerKey('character', character?.avatar || character?.name || fallback || 'default-character');
}

function getCurrentCharacterKey() {
    const ctx = safeContext();
    if (ctx?.groupId != null && String(ctx.groupId) !== '') return stableOwnerKey('group', String(ctx.groupId));
    const id = ctx?.characterId;
    const char = /^\d+$/.test(String(id ?? '')) ? ctx.characters?.[Number(id)] : null;
    return getCharacterKeyForRecord(char, ctx?.name2 || id || 'default-character');
}

function createEmptyNotebook() {
    return {
        managedItems: [],
        footstepProfiles: {},
        trackedPeople: {},
        recommendations: [],
        searchResults: [],
        createdAt: nowStamp(),
        updatedAt: nowStamp(),
    };
}

function normalizeNotebookShape(notebook) {
    const book = notebook && typeof notebook === 'object' && !Array.isArray(notebook) ? notebook : createEmptyNotebook();
    if (!Array.isArray(book.managedItems)) book.managedItems = [];
    if (!book.footstepProfiles || typeof book.footstepProfiles !== 'object' || Array.isArray(book.footstepProfiles)) book.footstepProfiles = {};
    if (!book.trackedPeople || typeof book.trackedPeople !== 'object' || Array.isArray(book.trackedPeople)) book.trackedPeople = {};
    if (!Array.isArray(book.recommendations)) book.recommendations = [];
    if (!Array.isArray(book.searchResults)) book.searchResults = [];
    book.updatedAt = book.updatedAt || nowStamp();
    return book;
}

function cloneSharedNotebookData(source) {
    const book = normalizeNotebookShape(clone(source && typeof source === 'object' && !Array.isArray(source)
        ? source
        : createEmptyNotebook()));
    return {
        managedItems: clone(book.managedItems),
        footstepProfiles: clone(book.footstepProfiles),
        trackedPeople: clone(book.trackedPeople),
        recommendations: clone(book.recommendations),
        searchResults: clone(book.searchResults),
    };
}

function assignSharedNotebookData(memory, source = null) {
    if (!memory || typeof memory !== 'object') return;
    const data = cloneSharedNotebookData(source);
    for (const key of SHARED_NOTEBOOK_KEYS) memory[key] = data[key];
}

function clearSharedNotebookData(memory) {
    assignSharedNotebookData(memory, null);
}

function sharedNotebookFingerprint(source) {
    try {
        const book = source && typeof source === 'object' && !Array.isArray(source) ? source : {};
        return JSON.stringify({
            managedItems: Array.isArray(book.managedItems) ? book.managedItems : [],
            footstepProfiles: book.footstepProfiles && typeof book.footstepProfiles === 'object' && !Array.isArray(book.footstepProfiles) ? book.footstepProfiles : {},
            trackedPeople: book.trackedPeople && typeof book.trackedPeople === 'object' && !Array.isArray(book.trackedPeople) ? book.trackedPeople : {},
            recommendations: Array.isArray(book.recommendations) ? book.recommendations : [],
            searchResults: Array.isArray(book.searchResults) ? book.searchResults : [],
        });
    } catch {
        return '';
    }
}

function isCompletelyEmptyStoredNotebook(notebook) {
    if (!notebook || typeof notebook !== 'object' || Array.isArray(notebook)) return false;
    const allowedKeys = new Set([
        ...SHARED_NOTEBOOK_KEYS,
        'createdAt',
        'updatedAt',
        'resetToken',
    ]);
    if (Object.keys(notebook).some(key => !allowedKeys.has(key))) return false;

    const arrayKeys = ['managedItems', 'recommendations', 'searchResults'];
    for (const key of arrayKeys) {
        if (!Object.hasOwn(notebook, key)) continue;
        if (!Array.isArray(notebook[key]) || notebook[key].length > 0) return false;
    }
    const objectKeys = ['footstepProfiles', 'trackedPeople'];
    for (const key of objectKeys) {
        if (!Object.hasOwn(notebook, key)) continue;
        if (!notebook[key] || typeof notebook[key] !== 'object' || Array.isArray(notebook[key]) || Object.keys(notebook[key]).length > 0) return false;
    }
    return true;
}

function arrayIdentity(item, index, prefix = 'item') {
    if (!item || typeof item !== 'object') return `${prefix}:${index}`;
    return String(item.id || item.sourceId || item.source || item.name || item.title || item.locationName || `${prefix}:${index}`);
}

function mergeArrayByIdentity(base = [], incoming = [], limit = Infinity, prefix = 'item') {
    const map = new Map();
    const add = (item, index, sourcePrefix) => {
        if (!item || typeof item !== 'object') return;
        const key = arrayIdentity(item, index, sourcePrefix);
        const previous = map.get(key) || {};
        map.set(key, { ...previous, ...item });
    };
    (Array.isArray(base) ? base : []).forEach((item, index) => add(item, index, prefix));
    (Array.isArray(incoming) ? incoming : []).forEach((item, index) => add(item, index, prefix));
    const values = Array.from(map.values());
    return Number.isFinite(limit) ? values.slice(0, Math.max(0, limit)) : values;
}

function mergeTrackedPeople(base = {}, incoming = {}) {
    const out = { ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}) };
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return out;
    Object.entries(incoming).forEach(([key, value]) => {
        if (!value || typeof value !== 'object') return;
        const previous = out[key] || {};
        const history = mergeArrayByIdentity(previous.history || [], value.history || [], Infinity, `${key}:history`);
        out[key] = { ...previous, ...value, history };
    });
    return out;
}

function notebookHasData(source) {
    if (!source || typeof source !== 'object') return false;
    return Boolean(
        (Array.isArray(source.managedItems) && source.managedItems.length) ||
        (source.footstepProfiles && typeof source.footstepProfiles === 'object' && Object.keys(source.footstepProfiles).length) ||
        (source.trackedPeople && typeof source.trackedPeople === 'object' && Object.keys(source.trackedPeople).length) ||
        (Array.isArray(source.recommendations) && source.recommendations.length) ||
        (Array.isArray(source.searchResults) && source.searchResults.length)
    );
}



function isValidMapData(map) {
    return !!map && typeof map === 'object' && Array.isArray(map.locations) && map.locations.length > 0;
}



function purgeLegacyMapBackupsFromChat(memory) {
    if (!memory || typeof memory !== 'object' || Array.isArray(memory)) return false;
    let changed = false;
    for (const key of ['lastMaps', 'activeMapBackups']) {
        if (Object.hasOwn(memory, key)) {
            delete memory[key];
            changed = true;
        }
    }
    return changed;
}

function runLegacySharedNotebookCleanupOnce(settings = getSettings()) {
    const completedVersion = Number(settings?.sharedNotebookMigrationVersion || 0);
    if (completedVersion >= SHARED_NOTEBOOK_MIGRATION_VERSION) {
        return { ran: false, cleanedBackups: 0, removedEmptyNotebooks: 0 };
    }

    const notebooks = settings?.characterNotebooks;
    let cleanedBackups = 0;
    let removedEmptyNotebooks = 0;
    if (notebooks && typeof notebooks === 'object' && !Array.isArray(notebooks)) {
        for (const [key, notebook] of Object.entries(notebooks)) {
            if (!notebook || typeof notebook !== 'object' || Array.isArray(notebook)) continue;
            let removedLegacyBackup = false;
            for (const legacyKey of ['lastMaps', 'activeMapBackups']) {
                if (Object.hasOwn(notebook, legacyKey)) {
                    delete notebook[legacyKey];
                    removedLegacyBackup = true;
                }
            }
            if (removedLegacyBackup) cleanedBackups += 1;
            if (isCompletelyEmptyStoredNotebook(notebook)) {
                delete notebooks[key];
                removedEmptyNotebooks += 1;
            }
        }
        if (Object.keys(notebooks).length === 0) delete settings.characterNotebooks;
    }

    // The marker is deliberately persisted even when there was nothing to
    // purge, so the all-character scan never repeats on later starts/uses.
    settings.sharedNotebookMigrationVersion = SHARED_NOTEBOOK_MIGRATION_VERSION;
    saveSettings();
    pushDebugLog('migration.sharedNotebooks.completed', '캐릭터 공용 수첩의 1회 저장소 정리를 완료했습니다.', {
        cleanedBackups,
        removedEmptyNotebooks,
        version: SHARED_NOTEBOOK_MIGRATION_VERSION,
    });
    return { ran: true, cleanedBackups, removedEmptyNotebooks };
}

const legacyChatMapCleanupQueued = new WeakSet();
function scheduleLegacyChatMapCleanupSave(memory) {
    if (!memory || legacyChatMapCleanupQueued.has(memory)) return;
    legacyChatMapCleanupQueued.add(memory);

    Promise.resolve().then(async () => {
        legacyChatMapCleanupQueued.delete(memory);
        const ctx = safeContext();
        if (!ctx?.chatMetadata || ctx.chatMetadata[METADATA_KEY] !== memory) return;
        try {
            if (typeof ctx.saveMetadata === 'function') await ctx.saveMetadata();
            else if (typeof ctx.saveChatMetadata === 'function') await ctx.saveChatMetadata();
            pushDebugLog('migration.chatMapBackups.purged', '현재 채팅의 예전 지도 백업을 정리했습니다.');
        } catch (error) {
            pushDebugLog('migration.chatMapBackups.purge.error', '현재 채팅의 예전 지도 백업 정리 저장에 실패했습니다.', serializeForDebug(error));
        }
    });
}

function normalizePreviousMapSnapshot(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !isValidMapData(value.map)) return null;
    return {
        map: value.map,
        selectedLocationId: String(value.selectedLocationId || value.map.currentLocationId || value.map.locations[0]?.id || ''),
        generatedAt: value.generatedAt || null,
        capturedAt: value.capturedAt || null,
        reason: String(value.reason || ''),
    };
}

function createPreviousMapSnapshot(memory = null, reason = 'refresh') {
    const target = memory || ensureMemory();
    if (!isValidMapData(target.map)) return null;

    return {
        map: clone(target.map),
        selectedLocationId: target.selectedLocationId || target.map.currentLocationId || target.map.locations[0]?.id || '',
        generatedAt: target.generatedAt || null,
        capturedAt: nowStamp(),
        reason: String(reason || 'refresh'),
    };
}

function commitPreviousMapSnapshot(memory = null, snapshot = null) {
    const target = memory || ensureMemory();
    const normalized = normalizePreviousMapSnapshot(snapshot);
    if (!normalized) return false;

    target.previousMap = normalized;
    pushDebugLog('map.rollback.capture', '현재 채팅의 직전 지도 스냅샷을 저장했습니다.', {
        reason: normalized.reason,
        locations: normalized.map.locations.length,
    });
    return true;
}

function hasPreviousMapSnapshot(memory = null) {
    const target = memory || ensureMemory();
    return Boolean(normalizePreviousMapSnapshot(target.previousMap));
}


async function restorePreviousMap() {
    if (activeMapGeneration) {
        toast(isModernTheme()
            ? '위치 신호망을 갱신하는 동안에는 직전 기록을 복원할 수 없습니다.'
            : '지도를 생성하는 동안에는 직전 지도를 되돌릴 수 없습니다.', 'info');
        return false;
    }

    const memory = ensureMemory();
    const prior = {map:memory.map, mapRevision:memory.mapRevision, discoveries:clone(memory.discoveries), selectedLocationId:memory.selectedLocationId, generatedAt:memory.generatedAt, lastAction:memory.lastAction, previousMap:memory.previousMap};
    const snapshot = normalizePreviousMapSnapshot(memory.previousMap);
    if (!snapshot) {
        toast(isModernTheme() ? '복원할 직전 위치 신호 기록이 없습니다.' : '되돌릴 직전 지도가 없습니다.', 'info');
        return false;
    }

    memory.map = clone(snapshot.map);
    memory.mapRevision = createMapRevisionToken();
    reconcileTransientDiscoveries(memory, memory.map);
    memory.selectedLocationId = snapshot.selectedLocationId || snapshot.map.currentLocationId || snapshot.map.locations[0]?.id || null;
    memory.generatedAt = snapshot.generatedAt || nowStamp();
    memory.lastAction = 'rollback-previous-map';
    // One-step rollback only. Once restored, the same snapshot cannot be
    // toggled back and forth or accidentally become a cross-chat history.
    memory.previousMap = null;

    const restoredRevision = memory.mapRevision;
    if (!await saveMemory(memory)) {
        if (getExistingMemory() === memory && memory.mapRevision === restoredRevision) Object.assign(memory, prior);
        return false;
    }
    if (!lifecycleEnabled || getExistingMemory() !== memory) return false;
    syncExtensionPrompt();
    renderMapView();
    toast(isModernTheme() ? '직전 위치 신호 기록을 복원했습니다.' : '직전 지도로 되돌렸습니다.', 'success');
    pushDebugLog('map.rollback.restore', '현재 채팅의 직전 지도 스냅샷을 복구했습니다.', {
        locations: memory.map.locations.length,
        reason: snapshot.reason || 'refresh',
    });
    return true;
}


function getCharacterNotebook(settings = getSettings(), key = getCurrentCharacterKey()) {
    const notebooks = getNotebookStore(settings);
    if (!notebooks || typeof notebooks !== 'object' || Array.isArray(notebooks)) {
        return { key, notebook: null };
    }
    const notebook = notebooks[key];
    if (!notebook || typeof notebook !== 'object' || Array.isArray(notebook)) {
        return { key, notebook: null };
    }
    return { key, notebook };
}

function getSharedNotebookResetToken(settings = getSettings(), key = getCurrentCharacterKey()) {
    const resets = settings?.characterNotebookResets;
    if (!resets || typeof resets !== 'object' || Array.isArray(resets)) return String(notebookFilesReady ? notebookFiles[key]?.resetToken || '' : '');
    return String(resets[key] || (notebookFilesReady ? notebookFiles[key]?.resetToken : '') || '');
}

function createSharedNotebookResetToken() {
    return `reset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function mergeMemoryIntoNotebook(notebook, memory) {
    if (!notebook || !memory) return notebook;
    notebook.managedItems = mergeArrayByIdentity(notebook.managedItems, memory.managedItems, Infinity, 'managed');
    notebook.footstepProfiles = { ...(notebook.footstepProfiles || {}), ...(memory.footstepProfiles || {}) };
    notebook.trackedPeople = mergeTrackedPeople(notebook.trackedPeople, memory.trackedPeople);
    notebook.recommendations = mergeArrayByIdentity(notebook.recommendations, memory.recommendations, Infinity, 'recommendation');
    notebook.searchResults = mergeArrayByIdentity(notebook.searchResults, memory.searchResults, Infinity, 'search');
    notebook.updatedAt = nowStamp();
    return normalizeNotebookShape(notebook);
}

function scheduleSharedNotebookMigrationSave(memory) {
    if (!memory || sharedNotebookMigrationSaveQueued.has(memory)) return;
    sharedNotebookMigrationSaveQueued.add(memory);
    Promise.resolve().then(async () => {
        sharedNotebookMigrationSaveQueued.delete(memory);
        const ctx = safeContext();
        if (!ctx?.chatMetadata || ctx.chatMetadata[METADATA_KEY] !== memory) return;
        await saveMemory(memory);
    });
}

function attachCharacterNotebook(memory) {
    const settings = getSettings();
    const key = getCurrentCharacterKey();
    const resetToken = getSharedNotebookResetToken(settings, key);
    if (
        attachedNotebookMemories.has(memory)
        && memory.sharedNotebookKey === key
        && String(memory.sharedNotebookResetAt || '') === resetToken
    ) {
        return memory;
    }

    let { notebook } = getCharacterNotebook(settings, key);
    let settingsChanged = false;
    if (resetToken && notebook && String(notebook.resetToken || '') !== resetToken) {
        if (notebookFilesReady) {
            throw new Error('공용 수첩 초기화와 서버 파일이 충돌합니다. 이전 데이터를 자동 복원하지 않습니다: '+key);
        }
        delete settings.characterNotebooks[key];
        if (Object.keys(settings.characterNotebooks).length === 0) delete settings.characterNotebooks;
        notebook = null;
        settingsChanged = true;
        pushDebugLog('notebook.reset.staleStoreDiscarded', '초기화 이전의 공용 수첩 복사본을 다시 불러오지 않았습니다.', { key });
    }

    const storedFingerprint = notebook ? sharedNotebookFingerprint(notebook) : '';
    const resetChanged = Boolean(resetToken && String(memory.sharedNotebookResetAt || '') !== resetToken);
    if (resetChanged) clearSharedNotebookData(memory);

    const oldKey = String(memory.sharedNotebookKey || '');
    const matchingOldOwners = oldKey && oldKey !== key ? knownNotebookIdentities(safeContext()).filter(item => item.legacy === oldKey) : [];
    const foreignOrAmbiguous = Boolean(oldKey && oldKey !== key &&
        (notebookFileIndex?.ambiguousLegacyKeys?.includes(oldKey) || matchingOldOwners.length !== 1 || matchingOldOwners[0].key !== key));
    if (foreignOrAmbiguous && notebookHasData(memory) && !memory.legacySharedNotebookBackup) {
        // Retain the old chat copy without injecting or assigning it to the
        // wrong owner. Existing server files remain intact as well.
        memory.legacySharedNotebookBackup = { key: oldKey, data: cloneSharedNotebookData(memory) };
        scheduleSharedNotebookMigrationSave(memory);
    }
    const mayMigrateChatCopy = !resetChanged && !foreignOrAmbiguous && notebookHasData(memory) && (
        !notebook || (!notebookFilesReady && memory.sharedNotebookKey !== key)
    );

    if (notebook) {
        const hydrated = normalizeNotebookShape(clone(notebook));
        if (mayMigrateChatCopy) mergeMemoryIntoNotebook(hydrated, memory);
        assignSharedNotebookData(memory, hydrated);
    } else if (mayMigrateChatCopy) {
        const hydrated = normalizeNotebookShape(createEmptyNotebook());
        mergeMemoryIntoNotebook(hydrated, memory);
        assignSharedNotebookData(memory, hydrated);
    } else {
        clearSharedNotebookData(memory);
    }

    memory.sharedNotebookKey = key;
    memory.sharedNotebookResetAt = resetToken;
    attachedNotebookMemories.add(memory);
    attachedNotebookFingerprints.set(memory, storedFingerprint);

    if (settingsChanged) saveSettings();
    if (mayMigrateChatCopy) {
        memory.sharedNotebookMigratedAt = nowStamp();
        pushDebugLog('notebook.migrate', `채팅 수첩을 캐릭터 공용 수첩으로 옮겼습니다: ${key}`, {
            managedItems: memory.managedItems?.length || 0,
            recommendations: memory.recommendations?.length || 0,
            searchResults: memory.searchResults?.length || 0,
            trackedPeople: Object.keys(memory.trackedPeople || {}).length,
        });
    }
    if (resetChanged || mayMigrateChatCopy) scheduleSharedNotebookMigrationSave(memory);
    return memory;
}

function persistCharacterNotebook(memory) {
    if (!memory || typeof memory !== 'object') return false;
    const settings = getSettings();
    const key = getCurrentCharacterKey();
    if (memory.sharedNotebookKey && memory.sharedNotebookKey !== key) throw new Error('지도 수첩의 캐릭터가 현재 채팅과 일치하지 않습니다.');
    const resetToken = getSharedNotebookResetToken(settings, key);
    const { notebook: storedNotebook } = getCharacterNotebook(settings, key);
    const before = attachedNotebookFingerprints.has(memory)
        ? attachedNotebookFingerprints.get(memory)
        : (storedNotebook ? sharedNotebookFingerprint(storedNotebook) : '');
    const after = sharedNotebookFingerprint(memory);
    const hasData = notebookHasData(memory);
    const resetMatches = !resetToken || String(storedNotebook?.resetToken || '') === resetToken;

    // Empty map/chat state must not manufacture a characterNotebooks entry.
    if (!storedNotebook && !hasData) {
        memory.sharedNotebookKey = key;
        memory.sharedNotebookResetAt = resetToken;
        attachedNotebookFingerprints.set(memory, '');
        return false;
    }
    if (storedNotebook && before === after && resetMatches) {
        memory.sharedNotebookKey = key;
        memory.sharedNotebookResetAt = resetToken;
        attachedNotebookFingerprints.set(memory, after);
        return false;
    }

    if (!notebookFilesReady && (!settings.characterNotebooks || typeof settings.characterNotebooks !== 'object' || Array.isArray(settings.characterNotebooks))) {
        settings.characterNotebooks = {};
    }
    const notebook = storedNotebook && typeof storedNotebook === 'object'
        ? storedNotebook
        : createEmptyNotebook();
    const shared = cloneSharedNotebookData(memory);
    for (const sharedKey of SHARED_NOTEBOOK_KEYS) notebook[sharedKey] = shared[sharedKey];
    delete notebook.lastMaps;
    delete notebook.activeMapBackups;
    if (resetToken) notebook.resetToken = resetToken;
    else delete notebook.resetToken;
    notebook.createdAt = notebook.createdAt || nowStamp();
    notebook.updatedAt = nowStamp();
    (notebookFilesReady ? notebookFiles : settings.characterNotebooks)[key] = notebook;
    memory.sharedNotebookKey = key;
    memory.sharedNotebookResetAt = resetToken;
    attachedNotebookFingerprints.set(memory, after);
    return true;
}


function enforceSingleQuestPerLocation(memory) {
    const map = memory?.map;
    if (!map || !Array.isArray(map.events)) return false;

    const managedEventIds = new Set((memory.managedItems || [])
        .filter(item => item?.status !== 'ignored' && String(item?.sourceId || '').startsWith('event:'))
        .map(item => String(item.sourceId).slice('event:'.length)));
    const selectedByLocation = new Map();
    const selectedEvents = [];
    const eventPriority = event => {
        if (managedEventIds.has(String(event?.id || ''))) return 3;
        if (['injected', 'held', 'observed'].includes(String(event?.status || ''))) return 2;
        if (String(event?.status || '') !== 'ignored') return 1;
        return 0;
    };

    for (const event of map.events) {
        if (!event || !event.locationId) continue;
        const locationId = String(event.locationId);
        const existing = selectedByLocation.get(locationId);
        if (!existing) {
            selectedByLocation.set(locationId, { index: selectedEvents.length, priority: eventPriority(event) });
            selectedEvents.push(event);
            continue;
        }
        const priority = eventPriority(event);
        if (priority > existing.priority) {
            selectedEvents[existing.index] = event;
            existing.priority = priority;
        }
    }

    const changed = selectedEvents.length !== map.events.length || selectedEvents.some((event, index) => event !== map.events[index]);
    if (changed) map.events = selectedEvents;
    if (Array.isArray(map.locations)) {
        for (const location of map.locations) {
            if (!location) continue;
            location.eventIds = selectedEvents.filter(event => event.locationId === location.id).map(event => event.id);
        }
    }
    return changed;
}

// A chat can be opened long after the extension settings were migrated.
function importMapState(ctx) {
    const metadata = ctx?.chatMetadata;
    if (!metadata || Object.hasOwn(metadata, METADATA_KEY)) return;
    const source = metadata.marauders_map_state;
    if (!source || typeof source !== 'object' || Array.isArray(source)) return;
    // Hydrate from the loaded chat; an ordinary chat or map save persists it.
    // Merely reading the map must not queue a full-chat write.
    metadata[METADATA_KEY] = clone(source);
}

function ensureMemory() {
    const ctx = stContext();
    if (!ctx.chatMetadata) ctx.chatMetadata = {};
    importMapState(ctx);
    if (!ctx.chatMetadata[METADATA_KEY]) ctx.chatMetadata[METADATA_KEY] = clone(EMPTY_MEMORY);
    const memory = ctx.chatMetadata[METADATA_KEY];
    for (const [key, value] of Object.entries(EMPTY_MEMORY)) {
        if (!Object.hasOwn(memory, key)) memory[key] = clone(value);
    }
    if (!Array.isArray(memory.managedItems)) memory.managedItems = [];
    if (!memory.footstepProfiles || typeof memory.footstepProfiles !== 'object' || Array.isArray(memory.footstepProfiles)) memory.footstepProfiles = {};
    if (!memory.trackedPeople || typeof memory.trackedPeople !== 'object' || Array.isArray(memory.trackedPeople)) memory.trackedPeople = {};
    if (!Array.isArray(memory.recommendations)) memory.recommendations = [];
    if (!Array.isArray(memory.searchResults)) memory.searchResults = [];
    if (!Array.isArray(memory.discoveries)) memory.discoveries = [];
    if (!Array.isArray(memory.discoveryHistory)) memory.discoveryHistory = [];
    if (isValidMapData(memory.map) && !memory.mapRevision) memory.mapRevision = createMapRevisionToken();
    const sharedCleanup = runLegacySharedNotebookCleanupOnce();
    const cleanedCurrentChat = purgeLegacyMapBackupsFromChat(memory);
    memory.previousMap = normalizePreviousMapSnapshot(memory.previousMap);
    attachCharacterNotebook(memory);
    if (cleanedCurrentChat) scheduleLegacyChatMapCleanupSave(memory);
    if (sharedCleanup.cleanedBackups || sharedCleanup.removedEmptyNotebooks || cleanedCurrentChat) {
        pushDebugLog('migration.mapScope.cleaned', '공용 지도 백업을 정리하고 지도 데이터를 채팅 전용으로 전환했습니다.', {
            sharedNotebooks: sharedCleanup.cleanedBackups,
            emptyNotebooks: sharedCleanup.removedEmptyNotebooks,
            currentChat: cleanedCurrentChat,
        });
    }
    // Migration from older versions.
    let sharedStatusMigrated = false;
    memory.managedItems.forEach(item => {
        if (item && item.status === 'observed') {
            item.status = 'held';
            sharedStatusMigrated = true;
        }
    });
    if (memory.map?.events) {
        memory.map.events.forEach(event => {
            if (event && event.status === 'observed') event.status = 'held';
        });
        enforceSingleQuestPerLocation(memory);
    }
    if (sharedStatusMigrated) scheduleSharedNotebookMigrationSave(memory);
    delete memory.logs;
    delete memory.injectionMode;
    return memory;
}

function getExistingMemory() {
    try {
        const ctx = safeContext();
        importMapState(ctx);
        const memory = ctx?.chatMetadata?.[METADATA_KEY];
        return memory && typeof memory === 'object' && !Array.isArray(memory) ? memory : null;
    } catch {
        return null;
    }
}

function saveMemory(memoryArg = null) {
    const contextAtQueue = safeContext();
    const metadataAtQueue = contextAtQueue?.chatMetadata || null;
    const chatSignatureAtQueue = getStableChatSignature();
    const epochAtQueue = lifecycleEpoch;
    const sequence = ++saveMemorySequence;

    const write = async () => {
        try {
            const currentContext = safeContext();
            if (!lifecycleEnabled || epochAtQueue !== lifecycleEpoch || !currentContext || !metadataAtQueue || currentContext.chatMetadata !== metadataAtQueue) {
                pushDebugLog('memory.save.skipped.chatChanged', '채팅이 바뀌어 이전 채팅의 저장 작업을 건너뛰었습니다.', { sequence });
                return false;
            }
            if (memoryArg && currentContext.chatMetadata?.[METADATA_KEY] !== memoryArg) {
                pushDebugLog('memory.save.skipped.replacedMemory', '더 최신 지도 메모리가 적용되어 이전 작업의 저장을 건너뛰었습니다.', { sequence });
                return false;
            }
            const currentSignature = getStableChatSignature();
            if (!chatSignatureAtQueue || chatSignatureAtQueue !== currentSignature) {
                pushDebugLog('memory.save.skipped.chatChanged', '채팅 서명이 바뀌어 이전 채팅의 저장 작업을 건너뛰었습니다.', {
                    sequence,
                    queuedFor: chatSignatureAtQueue,
                    current: currentSignature,
                });
                return false;
            }

            await ensureNotebookStorage(getCurrentCharacterKey());
            const resumed = safeContext();
            if (!lifecycleEnabled || epochAtQueue !== lifecycleEpoch || !resumed || resumed.chatMetadata !== metadataAtQueue ||
                getStableChatSignature() !== chatSignatureAtQueue || (memoryArg && resumed.chatMetadata?.[METADATA_KEY] !== memoryArg)) {
                pushDebugLog('memory.save.skipped.chatChanged','수첩 파일 확인 중 채팅이 변경되어 저장을 건너뛰었습니다.', {sequence});
                return false;
            }
            const ctx = stContext();
            // Read the already-mutated chat memory directly. Re-running
            // ensureMemory() here can reattach an older notebook copy over a
            // just-edited array before persistence.
            const memory = memoryArg || ctx.chatMetadata?.[METADATA_KEY] || ensureMemory();
            const notebookKey = getCurrentCharacterKey();
            if (resettingNotebookKeys.has(notebookKey) || (memory.sharedNotebookKey && memory.sharedNotebookKey !== notebookKey)) return false;
            const { notebook: previousNotebook } = getCharacterNotebook(getSettings(), notebookKey);
            const previousCopy = previousNotebook ? clone(previousNotebook) : null;
            const beforeFingerprint = attachedNotebookFingerprints.get(memory);
            const sharedNotebookChanged = persistCharacterNotebook(memory);
            // Commit one verified character file, not all SillyTavern settings.
            if (sharedNotebookChanged) {
                pendingNotebookWrites.set(notebookKey, previousCopy);
                try {
                    await writeCurrentNotebookFile(notebookKey);
                } catch (error) {
                    if (previousCopy) notebookFiles[notebookKey] = previousCopy;
                    else delete notebookFiles[notebookKey];
                    if (beforeFingerprint === undefined) attachedNotebookFingerprints.delete(memory);
                    else attachedNotebookFingerprints.set(memory,beforeFingerprint);
                    throw error;
                } finally {
                    pendingNotebookWrites.delete(notebookKey);
                }
                if (!lifecycleEnabled || epochAtQueue !== lifecycleEpoch || safeContext()?.chatMetadata !== metadataAtQueue || getStableChatSignature() !== currentSignature) {
                    pushDebugLog('memory.save.skipped.chatChanged', '수첩 저장 중 채팅이 변경되었습니다.', { sequence });
                    return false;
                }
            }
            const save = ctx.saveMetadata || ctx.saveChatMetadata;
            if (typeof save !== 'function') throw new Error('Chat metadata save API unavailable');
            if (await save.call(ctx) === false) throw new Error('Chat metadata save was rejected');
            if (!lifecycleEnabled || epochAtQueue !== lifecycleEpoch || safeContext()?.chatMetadata !== metadataAtQueue || getStableChatSignature() !== currentSignature) return false;
            pushDebugLog('memory.save.success', sharedNotebookChanged
                ? '지도 메모리와 변경된 캐릭터 공용 수첩을 저장했습니다.'
                : '지도 메모리만 저장했습니다. 캐릭터 공용 수첩은 변경되지 않았습니다.', {
                sequence,
                notebookKey: memory.sharedNotebookKey,
                sharedNotebookChanged,
                managedItems: memory.managedItems?.length || 0,
                recommendations: memory.recommendations?.length || 0,
                searchResults: memory.searchResults?.length || 0,
                discoveries: memory.discoveries?.length || 0,
                discoveryHistory: memory.discoveryHistory?.length || 0,
                trackedPeople: Object.keys(memory.trackedPeople || {}).length,
            });
            return true;
        } catch (error) {
            pushDebugLog('memory.save.error', '메모리 저장 실패', { sequence, error: serializeForDebug(error) });
            console.warn('[MarauderMap] 메모리 저장 실패:', error);
            if (lifecycleEnabled && epochAtQueue === lifecycleEpoch && getStableChatSignature() === chatSignatureAtQueue) toast('변경 내용을 저장하지 못했습니다. 다시 저장하거나 다른 기기의 변경을 확인해 주세요.', 'error');
            return false;
        }
    };

    // A rejected earlier save must not poison later writes. Each action still
    // resolves to its own success/failure result for callers that await it.
    const queued = saveMemoryQueue.then(write, write);
    saveMemoryQueue = queued.catch(() => false);
    return queued;
}

function getCurrentCharacterName() {
    try {
        const ctx = stContext();
        const char = Number.isInteger(ctx.characterId) ? ctx.characters?.[ctx.characterId] : null;
        return char?.name || ctx.name2 || '{{char}}';
    } catch {
        return '{{char}}';
    }
}

function getCurrentUserName() {
    try {
        const ctx = stContext();
        return ctx.name1 || '{{user}}';
    } catch {
        return '{{user}}';
    }
}

function getCharacterSummary() {
    try {
        const ctx = stContext();
        // SillyTavern's individual character IDs are array indices stored as strings.
        const id = ctx.characterId;
        const char = /^\d+$/.test(String(id ?? '')) ? ctx.characters?.[Number(id)] : null;
        const data = char?.data || char || {};
        const parts = [
            `Character name: ${char?.name || ctx.name2 || '{{char}}'}`,
            data.description ? `Description: ${stripLong(data.description, 2800)}` : '',
            data.personality ? `Personality: ${stripLong(data.personality, 2800)}` : '',
            data.scenario ? `Scenario: ${stripLong(data.scenario, 1400)}` : '',
        ].filter(Boolean);
        return parts.join('\n');
    } catch {
        return '';
    }
}

function getPersonaSummary() {
    try {
        const ctx = stContext();
        const description = ctx?.persona_description
            || ctx?.powerUserSettings?.persona_description
            || ctx?.powerUser?.persona_description
            || globalThis.power_user?.persona_description
            || ctx.getCharacterCardFields?.()?.persona
            || '';
        return [
            `Persona name: ${ctx?.name1 || '{{user}}'}`,
            description ? `Persona description: ${stripLong(description, 2200)}` : '',
        ].filter(Boolean).join('\n');
    } catch {
        return '';
    }
}

function getChatSnapshot(limit = 10) {
    try {
        const ctx = stContext();
        const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
        return chat.slice(-limit).map((m, i) => {
            const name = m.name || (m.is_user ? getCurrentUserName() : getCurrentCharacterName());
            const role = m.is_user ? 'user' : 'character/narration';
            const text = stripLong(String(m.mes || m.message || ''), 1400);
            return `[${i + 1}] ${name} (${role}): ${text}`;
        }).join('\n\n');
    } catch {
        return '';
    }
}

function stripLong(text, max) {
    const normalized = String(text || '').replace(/\s+/g, ' ').trim();
    return normalized.length > max ? `${clipRequest(normalized, max)}…` : normalized;
}

function safeId(text, fallback = 'loc') {
    const base = String(text || '').toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9가-힣]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 52);
    return base || `${fallback}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeStringArray(value, fallback = [], max = 16) {
    if (!Array.isArray(value)) return fallback;
    return value.map(v => typeof v === 'string' ? v : (v?.name || v?.label || JSON.stringify(v))).filter(Boolean).slice(0, max);
}

function uniqueStrings(values, max = 24) {
    const seen = new Set();
    const out = [];
    for (const raw of values || []) {
        const value = String(raw || '').replace(/\s+/g, ' ').trim();
        if (!value) continue;
        const key = value.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(value);
        if (out.length >= max) break;
    }
    return out;
}


function presentIdentityKey(value) {
    const raw = String(value || '')
        .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    if (!raw) return '';

    const aliases = [];
    for (const [pattern, key] of aliases) {
        if (pattern.test(raw)) return key;
    }
    return `text:${raw}`;
}

function uniquePresentStrings(values, max = 24) {
    const seen = new Set();
    const out = [];
    for (const raw of values || []) {
        const value = String(raw || '').replace(/\s+/g, ' ').trim();
        if (!value) continue;
        const key = presentIdentityKey(value);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(value);
        if (out.length >= max) break;
    }
    return out;
}

function isGenericPersonLabel(value) {
    return /^(주변 인물|가까운 주변 인물들|인물이 뚜렷하게 보이지 않음|사람들|몇몇 인물|여러 사람|students|people|npc)$/i.test(String(value || '').trim());
}


function isGroupPersonLabel(value) {
    const raw = String(value || '').replace(/\s+/g, ' ').trim();
    if (!raw) return false;
    const body = raw.replace(/^👥\s*/, '').trim();
    if (raw.startsWith('👥')) return true;
    if (/\b(?:groups?|crowds?|students|people|guests|workers|passengers|spectators|attendees|visitors|professors|guards|prefects|ghosts|officers|children|adults)\b/i.test(body)) return true;
    if (/\bstaff\b(?!\s+(?:member|officer|sergeant)\b)/i.test(body)) return true;

    // A numeric count is plural only when the upper count is greater than one.
    // This deliberately preserves useful singular signals such as "경비원 1명".
    for (const match of body.matchAll(/(\d{1,3})(?:\s*(?:~|-|–|—)\s*(\d{1,3}))?\s*(명|인|마리)(?:가량|정도)?/g)) {
        if (Number(match[2] || match[1]) > 1) return true;
    }

    const countedPlural = '(?:한두|두세|네댓|두|세|네|넷|다섯|여섯|일곱|여덟|아홉|열두|열세|열네|열한|열|스무|스물|서른|마흔|쉰|예순|일흔|여든|아흔|몇|수십|수백|수)';
    const countedTarget = '(?:명|인|마리|사람|인물|학생|손님|직원|승객|집요정)';
    if (new RegExp(`${countedPlural}\\s*${countedTarget}`).test(body)) return true;
    if (/(?:여러|몇몇|다수의?)\s*(?:명|인|마리|사람|인물|학생|손님|직원|교직원|승객|집요정|요정|주민|관중|참가자|방문객|동물|마법사|교수|반장|경비원)/.test(body)) return true;
    if (/(?:사람|인물|학생|집요정|요정|손님|직원|교직원|행인|방문객|주민|관중|선수|병사|기사|경비원|요원|시종|하인|아이|어른|마법사|상인|점원|연구원|간호사|의사|환자|기자|경찰|작업자|관계자|참가자|관람객|승객|선원|부엉이|동물)들(?:은|는|이|가|을|를|의|과|와|도|만|에서|에게|으로|로)?(?:\s|$|[,·])/.test(body)) return true;
    if (/(?:무리|군중|일행|떼|군단|대열|행렬|인파|단체|집단)(?:은|는|이|가|을|를|의|과|와|도|만|에서|에게|으로|로)?(?:\s|$|[,·])/.test(body)) return true;
    return false;
}


function isIndividualSignalLabel(value) {
    const raw = String(value || '').replace(/\s+/g, ' ').trim();
    if (!raw || isGenericPersonLabel(raw) || isGroupPersonLabel(raw)) return false;
    return true;
}

function isNamedMapSignalLabel(value) {
    const raw = String(value || '').replace(/\s+/g, ' ').trim();
    if (!isIndividualSignalLabel(raw) || /^\?\?\?$/.test(raw) || isLegacyUnknownPersonLabel(raw)) return false;
    if (!/\p{L}/u.test(raw) || /^\?+$/u.test(raw)) return false;
    if (/^(?:미상|정체\s*미상|신원\s*미상|이름\s*없(?:는|음)|알\s*수\s*없(?:는|음)|unknown|unnamed)(?:\s|$)/i.test(raw)) return false;

    // Whole-map markers must identify one usable person, not a counted body,
    // an activity sentence, or a role that could describe anybody nearby.
    if (/(?:\d{1,3}|한)\s*(?:명|인|마리)(?:가량|정도)?(?:\s|$)/.test(raw)) return false;
    if (/\b(?:one|a single)\s+(?:person|student|guard|worker|guest|animal)\b/i.test(raw)) return false;
    if (/(?:하고|하러|하며|하면서|하는|하던|있는|있던|자는|자고|걷는|서성이는|분류하는|기다리는|지나가는|살피는|나누는|옮기는|정리하는|준비하는|근무하는|순찰하는|읽는|든|선|앉은|누운|입은|쓴|확인\s*중인)\s/.test(raw)) return false;
    if (/\b(?:sleeping|waiting|walking|sorting|carrying|watching|working|patrolling|passing|standing|sitting)\b/i.test(raw)) return false;
    if (raw.split(/\s+/).length > 8 || raw.length > 64) return false;

    const genericRole = /^(?:교수|학생|반장|유령|경비|경비원|집요정|요정|사서|시종|하인|직원|점원|상인|간호사|의사|환자|기자|경찰|요원|병사|기사|연구원|조교|관리인|담당자|방문객|손님|행인|고양이|개|부엉이|마법사|소년|소녀|남자|여자|인물|사람|professor|student|prefect|ghost|guard|house elf|elf|librarian|servant|staff member|worker|visitor|guest|passerby|wizard|witch|boy|girl|man|woman|person|figure)$/i;
    if (genericRole.test(raw)) return false;
    if (/^(?:야간|주간|당직|신입|보조|수석|근처|낯선|젊은|늙은|잠든|졸고 있는|순찰 중인|문 앞의|붉은 망토의|검은 망토의|복면의|얼굴을 가린|이름 없는)\s+(?:교수|학생|반장|유령|경비|경비원|집요정|요정|사서|시종|직원|점원|상인|간호사|의사|환자|기자|경찰|요원|병사|기사|연구원|조교|관리인|마법사|소년|소녀|남자|여자|인물|사람)$/i.test(raw)) return false;
    return true;
}

function isRenderableMapFootstep(footstep) {
    if (!footstep || typeof footstep !== 'object') return false;
    // Explicit person-search results remain displayable even when the user
    // searched for a unique title rather than a personal name.
    if (/^search-foot-/i.test(String(footstep.id || ''))) return isIndividualSignalLabel(footstep.label);
    return isNamedMapSignalLabel(footstep.label);
}

function isLegacyUnknownPersonLabel(value) {
    return /^(?:unknown|이름이 흐릿한 발자국|정체 불명|정체불명|알 수 없는 사람)$/i.test(String(value || '').replace(/\s+/g, ' ').trim());
}


function exactPresentTextKey(value) {
    return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function isCrowdSummaryLabel(value) {
    const raw = String(value || '').replace(/\s+/g, ' ').trim();
    return Boolean(raw) && isGroupPersonLabel(raw);
}

function normalizePresentDisplayLabel(value) {
    let raw = String(value || '').replace(/\s+/g, ' ').trim();
    if (!raw) return '';

    if (raw.startsWith('👥') && !isCrowdSummaryLabel(raw)) {
        raw = raw.replace(/^👥\s*/, '').trim();
    }


    return raw;
}

function isAmbientPresenceLabel(value) {
    const raw = String(value || '').replace(/\s+/g, ' ').trim();
    if (!raw || isGenericPersonLabel(raw)) return true;
    if (isGroupPersonLabel(raw)) return true;

    // Existing aliases are used only to recognise a known person, never to
    // rewrite its displayed name. Named characters must come from the model.
    if (presentIdentityKey(raw).startsWith('person:')) return false;
    if (extractKnownNames(raw).length) return false;

    return /^(?:a|an|the|two|three|several|some|nearby|passing|busy|quiet|local|late|sleepy|hurried|watchful|worried|nervous|rain-soaked|half-asleep)\b/i.test(raw)
        || /\b(?:students?|people|person|group|crowd|passers?-?by|observer|visitors?|guests?|staff|workers?|players?|spectators?|authority figure|figure|prefect|professor|ghost|owl)\b/i.test(raw)
        || /(?:학생|사람|인물|무리|일행|행인|손님|직원|교직원|관찰자|목격자|교수|반장|유령|경비|시종|선수|관중|지나가는|주변|몇몇|두\s*사람|세\s*사람|발자국)/.test(raw);
}

function isNamedPresentLabel(value) {
    const raw = String(value || '').replace(/\s+/g, ' ').trim();
    return Boolean(raw) && !isAmbientPresenceLabel(raw) && !/^\?\?\?$/.test(raw);
}

function enforceExactNamedPersonLocations(locations) {
    const placements = new Map();
    for (const location of locations || []) {
        location.present = (location.present || []).filter(value => {
            if (!isNamedPresentLabel(value)) return true;
            const key = exactPresentTextKey(value);
            if (!key || placements.has(key)) return false;
            placements.set(key, location.id);
            return true;
        });
    }
    return placements;
}


function simplifyFootstepLabel(value) {
    let label = String(value || '').replace(/\s+/g, ' ').trim();
    if (!label) return '???';
    if (/^\?\?\?$/.test(label) || isLegacyUnknownPersonLabel(label)) return '???';

    // The map should show names/titles only. Remove activity/status fragments
    // such as "[busy]", "(carrying books)", "— whispering", or ": waiting".
    label = label
        .replace(/【[^】]*】/g, '')
        .replace(/\[[^\]]*\]/g, '')
        .replace(/\([^)]*\)/g, '')
        .replace(/\s+[—–]\s+.*$/g, '')
        .replace(/:\s+.*$/g, '')
        .replace(/,\s+.*$/g, '')
        .replace(/^\s*(?:a|an|the)\s+/i, '')
        .trim();

    const lower = label.toLowerCase();
    const roleMap = [
        [/professor|교수/, '교수'],
        [/student|학생/, '학생'],
        [/prefect|반장/, '반장'],
        [/ghost|유령/, '유령'],
        [/guard|경비|기사|병사/, '경비'],
        [/servant|시녀|하인/, '시종'],
    ];
    // If the model produced a full descriptive phrase instead of a name, reduce it
    // to a compact role label rather than letting a sentence clutter the parchment.
    if (label.split(/\s+/).length > 4 || /\b(carrying|walking|whispering|waiting|patrolling|crossing|busy|sleepy|arguing|holding|watching)\b/i.test(label)) {
        for (const [pattern, fallback] of roleMap) {
            if (pattern.test(lower) || pattern.test(label)) return fallback;
        }
    }

    return label.slice(0, 34) || '???';
}

function normalizeLiteralEmoji(value, fallback = '') {
    const compact = String(value || '').trim().replace(/\s+/g, '');
    if (!compact || /[a-z0-9가-힣]/iu.test(compact)) return fallback;
    let graphemeCount = Array.from(compact).length;
    try {
        graphemeCount = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(compact)].length;
    } catch {
        // Array.from remains a conservative fallback in older WebViews.
    }
    const hasEmoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(compact);
    return hasEmoji && graphemeCount === 1 && Array.from(compact).length <= 12 ? compact : fallback;
}

const KNOWN_NAME_PATTERNS = [];

function extractKnownNames(text) {
    const source = String(text || '');
    return KNOWN_NAME_PATTERNS.filter(name => source.includes(name));
}

function getArrayFromAliases(obj, keys) {
    for (const key of keys) {
        if (Array.isArray(obj?.[key])) return obj[key];
    }
    return null;
}


function locationCrowdMinimum(name, situation = '', map = {}) {
    // Do not auto-fill people by place type. The model must judge visible people
    // from the exact room/area, time, event, and density in the generation prompt.
    return 0;
}

function inferPeopleForLocation(name, situation = '', map = {}) {
    const text = `${name} ${situation} ${map.regionName || ''} ${map.worldSummary || ''}`;
    const lower = text.toLowerCase();
    const people = [];

    if (/도서관|library|서고/.test(lower)) people.push('사서', '책을 찾는 사람', '조용히 메모하는 인물', '구석 자리를 지키는 학생', '책장 사이를 맴도는 사람');
    else if (/연회|식당|hall|dining|banquet/.test(lower)) people.push('손님들', '서빙하는 사람', '입구를 살피는 인물', '낮게 대화하는 무리', '늦게 들어온 사람', '구석 테이블의 관찰자');
    else if (/복도|corridor|통로/.test(lower)) people.push('지나가는 사람', '순찰 중인 인물', '문가에 멈춘 발자국', '급히 속삭이는 두 사람', '벽 쪽에 선 목격자');
    else if (/사무실|office/.test(lower)) people.push('담당자', '서류를 든 직원', '기다리는 방문자', '문밖을 살피는 사람', '늦게 남은 보조 직원');
    else if (/시장|market|상점|shop|street/.test(lower)) people.push('상인', '물건을 고르는 손님', '골목을 살피는 사람', '지나가는 행인들', '가격을 두고 다투는 두 사람');
    else people.push('그 장소에 머무는 인물들', '지나가는 사람', '잠시 멈춘 발자국', '상황을 지켜보는 인물', '낮게 대화하는 두 사람');

    return uniqueStrings(people, 6);
}

function makeCrowdSummariesForLocation(name = '', situation = '', map = {}) {
    const text = `${name} ${situation} ${map.regionName || ''} ${map.worldSummary || ''}`;
    const lower = text.toLowerCase();

    if (/도서관|library/.test(lower)) return ['👥 책을 찾거나 과제를 정리하는 학생들 여러 명'];
    if (/대연회장|연회장|great hall|식당|dining|banquet/.test(lower)) return ['👥 식사와 잡담을 나누는 학생들 여러 명', '👥 테이블 사이를 오가는 학생 무리'];
    if (/주방|kitchen/.test(lower)) return ['👥 바쁘게 오가는 주방 사람들 여러 명'];
    if (/시장|market/.test(lower)) return ['👥 물건을 고르는 손님들 여러 명'];
    if (/술집|tavern|pub/.test(lower)) return ['👥 잔을 기울이며 수군대는 손님들 여러 명'];
    if (/역|station/.test(lower)) return ['👥 발걸음을 재촉하는 승객들 여러 명'];
    if (/교실|classroom/.test(lower)) return ['👥 수업 준비를 하는 학생들 여러 명'];
    if (/복도|corridor|hallway/.test(lower)) return ['👥 지나가며 속삭이는 학생들 여러 명'];
    return ['👥 주변에 머무는 사람들 여러 명'];
}

function makeCrowdSummaryForLocation(name = '', situation = '', map = {}) {
    return makeCrowdSummariesForLocation(name, situation, map)[0] || '👥 주변에 머무는 사람들 여러 명';
}

function normalizePresentForLocation(loc, map, fallback = [], max = 6) {
    const aliases = getArrayFromAliases(loc, ['present', 'people', 'characters', 'npcs', 'NPCs', 'occupants', 'presentPeople', 'peoplePresent', '인물', '주변인물']);
    // Keep model-chosen names exactly as written. Automatic crowd filling may add
    // only ambient/group descriptions; it never adds a named character on its own.
    let values = normalizeStringArray(aliases, [], max)
        .map(normalizePresentDisplayLabel)
        .filter(v => v && !isGenericPersonLabel(v));
    const crowdSummaries = makeCrowdSummariesForLocation(loc.name || '', loc.situation || '', map);
    const crowdSummary = crowdSummaries[0] || '👥 주변에 머무는 사람들 여러 명';
    const inferred = uniquePresentStrings([
        ...crowdSummaries,
        ...inferPeopleForLocation(loc.name || '', loc.situation || '', map)
            .map(normalizePresentDisplayLabel)
            .filter(isAmbientPresenceLabel),
    ], 4);
    const minimum = locationCrowdMinimum(loc.name || '', loc.situation || '', map);
    if (values.length < minimum) {
        const fillLimit = Math.min(max, Math.max(minimum, values.length));
        values = uniquePresentStrings([...values, ...inferred, ...fallback], fillLimit);
    }
    if (values.length < minimum) {
        const fillLimit = Math.min(max, Math.max(minimum, values.length));
        values = uniquePresentStrings([
            ...values,
            crowdSummary,
            '👥 근처에서 낮게 대화하는 사람들 여러 명',
            '👥 잠시 머무는 관찰자 몇 명',
            '👥 지나가는 사람들 여러 명',
        ], fillLimit);
    }
    const hasCrowdSummary = values.some(isCrowdSummaryLabel);
    const shouldAddCrowdSummary = minimum > 0 && values.length > 0 && values.length < max && !hasCrowdSummary;
    if (shouldAddCrowdSummary) {
        const addCount = /휴게실|공용실|common room/i.test(String(loc.name || '')) ? 2 : 1;
        values = uniquePresentStrings([...values, ...crowdSummaries], Math.min(max, values.length + addCount));
    }
    return uniquePresentStrings(values, max).slice(0, max);
}

function synthesizeFootsteps(map, locations, existingFootsteps, currentLocationId, namedPlacements = new Map()) {
    const out = [];
    const existingKey = new Set();
    const add = (footstep = {}) => {
        const label = String(footstep.label || '').trim();
        const locationId = String(footstep.locationId || '');
        if (out.length >= FOOTSTEP_LIMIT || !isRenderableMapFootstep(footstep) || !locationId) return;

        const nameKey = exactPresentTextKey(label);
        const assignedLocation = namedPlacements.get(nameKey)
            ? namedPlacements.get(nameKey)
            : locationId;
        const key = /^\?\?\?$/.test(label) ? `unknown:${assignedLocation}` : `person:${nameKey}`;
        if (existingKey.has(key)) return;

        existingKey.add(key);
        out.push({
            id: String(footstep.id || `auto-foot-${safeId(label)}-${safeId(assignedLocation)}-${out.length}`),
            label,
            locationId: assignedLocation,
            status: String(footstep.status || '지도 위를 지나가는 중'),
            visibleName: footstep.visibleName !== false && !/흐릿|이름 없는|unknown|\?\?\?/i.test(label),
        });
    };

    for (const fp of existingFootsteps || []) {
        add(fp);
    }

    return out.slice(0, FOOTSTEP_LIMIT);
}


function firstMeaningfulSentence(text, fallback = '') {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return fallback;
    const parts = clean.match(/[^.!?。！？\n]+[.!?。！？]?/g) || [clean];
    return (parts[0] || clean).trim() || fallback;
}

function getMapTopFallbacks(map = {}, locations = []) {
    const currentRaw = String(map.currentLocation || map.currentRegion || map.region || map.place || '').trim();
    const firstLoc = locations[0] || {};
    const firstName = String(firstLoc.name || '').trim();
    const firstSituation = String(firstLoc.situation || '').trim();
    const firstDetails = String(firstLoc.details || '').trim();

    const regionName =
        String(map.regionName || '').trim() ||
        currentRaw ||
        firstName ||
        '현재 구역';

    const worldSummary =
        String(map.worldSummary || map.summary || map.areaSummary || '').trim() ||
        firstMeaningfulSentence(firstSituation || firstDetails, '현재 장면과 주변 장소의 상황이 이어지고 있습니다.');

    const timeHint =
        String(map.timeHint || map.currentTime || map.time || map.when || '').trim() ||
        '현재 장면 시점';

    return { regionName, worldSummary, timeHint };
}



function isPlaceholderLocationName(value) {
    const name = String(value || '').replace(/\s+/g, ' ').trim();
    if (!name) return true;
    if (name.length > 80) return true;
    return /^(?:(?:장소|위치|로케이션|location|place)\s*#?\d*|unknown(?: location)?|알 수 없는 (?:장소|위치)|위치 (?:신호 )?흐림|(?:정확한 )?(?:장소|위치)(?:는|가)?\s*(?:불명|미상|모름|확인되지 않음|확인 불가)|추적 (?:불가|실패)|미상|불명)$/i.test(name)
        || /(?:어딘가|어느 곳|정확한 장소는? (?:불명|미상)|장소를? 알 수 없|위치를? 알 수 없|확실하지 않은 (?:장소|위치))/i.test(name);
}

const MAP_SITUATION_BEATS = ['layout', 'access', 'surfaces', 'light', 'sound', 'air', 'movement', 'activity'];

function readLocationProse(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) value = MAP_SITUATION_BEATS.map(key => value[key]);
    if (!Array.isArray(value)) return String(value);
    return value.filter(line => typeof line === 'string').map(line => line.trim()).filter(Boolean).join(' ');
}

function normalizeMap(raw, options = {}) {
    const userName = getCurrentUserName();
    const charName = getCurrentCharacterName();
    const map = raw && typeof raw === 'object' ? raw : {};
    const locations = Array.isArray(map.locations) ? map.locations : [];
    const discardedLocations = [];
    const usedLocationIds = new Set();
    const fullGeneration = options?.source === 'full-generation';
    const generationMode = normalizeOutputMode(options?.outputMode || 'basic');
    const locationLimit = fullGeneration ? (generationMode === 'saver' ? 7 : 9) : 12;
    const eventLimit = fullGeneration ? (generationMode === 'saver' ? 3 : 5) : 14;
    const normalizedLocations = locations.slice(0, locationLimit).map((loc, index) => {
        if (!loc || typeof loc !== 'object' || Array.isArray(loc)) {
            discardedLocations.push({ index, reason: 'invalid object' });
            return null;
        }
        const rawName = String(loc.name || loc.locationName || loc.title || loc.label || loc.place || '').trim();
        if (isPlaceholderLocationName(rawName)) {
            discardedLocations.push({ index, reason: 'placeholder name', name: rawName });
            return null;
        }
        const name = rawName;
        const baseId = String(loc.id || safeId(name, `loc-${index}`));
        let id = baseId;
        let suffix = 2;
        while (usedLocationIds.has(id)) id = `${baseId}-${suffix++}`;
        usedLocationIds.add(id);
        const situation = readLocationProse(loc.situation || loc.currentSituation || loc.description || '') || '이 장소의 현재 상황이 아직 또렷하지 않다.';
        const details = readLocationProse(loc.details || loc.detail || loc.observation || loc.situation || '');
        const rawIcon = String(loc.icon || '').trim();
        // Do not guess meaning from a local place-name dictionary. Missing or
        // malformed model output gets only a technical pin until the focused
        // AI icon review can judge every returned place together.
        const icon = normalizeLiteralEmoji(rawIcon, '📍');
        const presenceSource = loc.situation && typeof loc.situation === 'object' ? { ...loc, situation } : loc;
        const present = normalizePresentForLocation(presenceSource, map, [index === 0 ? userName : '', index === 0 ? charName : ''].filter(Boolean), 6);
        return {
            id,
            name,
            icon,
            situation,
            details,
            present,
            clues: normalizeStringArray(loc.clues || loc.hooks || loc.signs || loc.events, [], 10),
            eventIds: [],
            injectionText: String(loc.injectionText || loc.injection || loc.roleplayContext || ''),
        };
    }).filter(Boolean);

    if (discardedLocations.length) {
        pushDebugLog('map.normalize.locations.discarded', '유효하지 않은 장소만 제외하고 나머지 지도를 사용합니다.', {
            discarded: discardedLocations,
            accepted: normalizedLocations.length,
        });
    }

    if (normalizedLocations.length === 0) {
        throw new Error('API 연결이 불안정합니다.');
    }

    const validIds = new Set(normalizedLocations.map(l => l.id));
    const locationIdByName = new Map(normalizedLocations.map(loc => [String(loc.name).trim().toLowerCase(), loc.id]));
    const resolveLocationId = (item = {}) => {
        if (validIds.has(item.locationId)) return item.locationId;
        const name = String(item.locationName || item.place || item.location || '').trim().toLowerCase();
        return locationIdByName.get(name) || '';
    };
    const requestedCurrentId = validIds.has(map.currentLocationId)
        ? map.currentLocationId
        : locationIdByName.get(String(map.currentLocationName || '').trim().toLowerCase());
    const currentLocationId = requestedCurrentId || normalizedLocations[0].id;
    const namedPlacements = enforceExactNamedPersonLocations(normalizedLocations);

    // Split quest collections are a full-map model-output contract only.
    // Saved maps and single-location refreshes continue to use legacy events[].
    const hasSeparatedQuestGroups = fullGeneration
        && (Array.isArray(map.worldEvents) || Array.isArray(map.personalEvents));
    const worldQuestLimit = generationMode === 'saver' ? 2 : 4;
    const separatedEvents = hasSeparatedQuestGroups
        ? [
            ...(Array.isArray(map.worldEvents) ? map.worldEvents.map(event => ({ event, scope: 'world' })) : []),
            ...(Array.isArray(map.personalEvents) ? map.personalEvents.map(event => ({ event, scope: 'personal' })) : []),
        ]
        : [];
    const rawEvents = hasSeparatedQuestGroups ? separatedEvents
        : (Array.isArray(map.events) ? map.events.slice(0, eventLimit).map(event => ({ event })) : []);
    const occupiedEventLocations = new Set();
    const questCounts = { world: 0, personal: 0 };
    const events = rawEvents.flatMap(({ event, scope }, index) => {
        const discard = reason => {
            if (hasSeparatedQuestGroups) pushDebugLog('map.quest.discard', '생성 퀘스트를 지도에 추가하지 않았습니다.', {
                index, scope, reason, title: typeof event?.title === 'string' ? event.title : '',
                locationName: typeof event?.locationName === 'string' ? event.locationName : '',
            });
            return [];
        };
        if (!event || typeof event !== 'object' || Array.isArray(event)) return discard('invalid-record');
        const rawSummary = String(event.summary || '').trim();
        const rawDetails = String(event.details || '').trim();
        if (!String(event.title || '').trim() && !rawSummary && !rawDetails) return discard('empty-record');
        const resolvedLocationId = resolveLocationId(event);
        // A newly generated split quest must point to one of the locations in
        // the same response. Do not silently move a world quest into the
        // protagonists' current location when the model misspells a place.
        if (hasSeparatedQuestGroups && !resolvedLocationId) return discard('unknown-location');
        if (hasSeparatedQuestGroups && resolvedLocationId === currentLocationId) return discard('current-location');
        const locationId = resolvedLocationId || currentLocationId;
        if (occupiedEventLocations.has(locationId)) return discard('duplicate-location');
        if (hasSeparatedQuestGroups && questCounts[scope] >= (scope === 'world' ? worldQuestLimit : 1)) return discard('scope-limit');
        occupiedEventLocations.add(locationId);
        if (hasSeparatedQuestGroups) questCounts[scope]++;
        const fallbackLocationName = normalizedLocations.find(l => l.id === locationId)?.name || '';
        const rawTitle = String(event.title || '').trim();
        const title = rawTitle && !isGenericEventTitle(rawTitle) ? rawTitle : (fallbackLocationName || `위치 ${index + 1}`);
        const id = String(event.id || `event-${safeId(title, `event-${index}`)}-${index + 1}`);
        return [{
            id,
            title,
            locationId,
            summary: String(event.summary || '양피지 위에 희미한 사건의 흔적이 남아 있다.'),
            details: String(event.details || event.summary || ''),
            reward: String(event.reward || event.possibleReward || event.outcome || '보상 정보 없음'),
            questScope: String(scope || event.questScope || event.scope || 'legacy'),
            severity: String(event.severity || '보통'),
            // New observations from the parchment never become active injections automatically.
            // User choices in the reflection panel are the only source of observed/held/injected states.
            status: options.preserveEventStatuses?.get(id) || 'available',
            injectionText: String(event.injectionText || ''),
        }];
    });

    for (const event of events) {
        const loc = normalizedLocations.find(l => l.id === event.locationId);
        if (loc && !loc.eventIds.includes(event.id)) loc.eventIds.push(event.id);
    }

    let footsteps = Array.isArray(map.footsteps) ? map.footsteps.map((fp, index) => {
        if (!fp || typeof fp !== 'object' || Array.isArray(fp)) return null;
        const resolvedLocationId = resolveLocationId(fp);
        if (!resolvedLocationId) return null;
        const rawLabel = String(fp.label || fp.name || fp.person || '???').replace(/\s+/g, ' ').trim();
        const searchResult = /^search-foot-/i.test(String(fp.id || ''));
        if (!(searchResult ? isIndividualSignalLabel(rawLabel) : isNamedMapSignalLabel(rawLabel))) return null;
        const label = simplifyFootstepLabel(rawLabel);
        if (!(searchResult ? isIndividualSignalLabel(label) : isNamedMapSignalLabel(label))) return null;
        return {
            id: String(fp.id || `foot-${safeId(fp.label || fp.name || fp.person || 'unknown')}-${index + 1}`),
            label,
            locationId: resolvedLocationId,
            status: String(fp.status || fp.activity || '움직임이 희미하다.'),
            visibleName: fp.visibleName !== false && !/^\?\?\?$/.test(label),
        };
    }).filter(Boolean).slice(0, FOOTSTEP_LIMIT) : [];

    footsteps = synthesizeFootsteps(map, normalizedLocations, footsteps, currentLocationId, namedPlacements);

    const top = getMapTopFallbacks(map, normalizedLocations);

    return {
        mapTitle: getThemeConfig().shortLabel,
        regionName: top.regionName,
        worldSummary: top.worldSummary,
        timeHint: top.timeHint,
        currentLocationId,
        locations: normalizedLocations,
        footsteps,
        events,
    };
}

const QUEST_SCHEMA_ITEM = {
    type: 'object',
    properties: {
        title: { type: 'string' },
        locationName: { type: 'string' },
        summary: { type: 'string' },
        details: { type: 'string' },
        reward: { type: 'string' },
    },
    required: ['title', 'locationName', 'summary', 'details', 'reward'],
};

const MAP_SCHEMA = {
    name: 'RoleplayAreaModel',
    description: 'Structured localized location and scene data for the supplied roleplay.',
    strict: true,
    value: {
        '$schema': 'http://json-schema.org/draft-04/schema#',
        type: 'object',
        properties: {
            regionName: { type: 'string' },
            worldSummary: { type: 'string' },
            timeHint: { type: 'string' },
            currentLocationName: { type: 'string' },
            locations: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        name: { type: 'string' },
                        icon: { type: 'string', description: "One literal emoji that directly depicts this place's defining function, object, or physical identity." },
                        situation: { type: 'string' },
                        details: { type: 'string' },
                        present: { type: 'array', items: { type: 'string' } },
                        clues: { type: 'array', items: { type: 'string' } },
                    },
                    required: ['name', 'icon', 'situation', 'details', 'present', 'clues'],
                },
            },
            footsteps: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        label: { type: 'string' },
                        locationName: { type: 'string' },
                        status: { type: 'string' },
                    },
                    required: ['label', 'locationName', 'status'],
                },
            },
            worldEvents: {
                type: 'array',
                items: QUEST_SCHEMA_ITEM,
            },
            personalEvents: {
                type: 'array',
                items: QUEST_SCHEMA_ITEM,
            },
        },
        required: ['regionName', 'worldSummary', 'timeHint', 'currentLocationName', 'locations', 'footsteps', 'worldEvents', 'personalEvents'],
    },
};

function getMapSchema(outputMode = getOutputModeKey()) {
    const mode = normalizeOutputMode(outputMode);
    const schema = clone(MAP_SCHEMA);
    schema.name = mode === 'saver' ? 'RoleplayAreaSaverModel' : 'RoleplayAreaBasicModel';
    const locations = schema.value.properties.locations;
    locations.maxItems = mode === 'saver' ? 7 : 9;
    const prose = locations.items.properties;
    // A few connected narrative passages keep the JSON manageable without
    // forcing one sentence for each physical/sensory category.
    // readLocationProse() still accepts earlier eight-key objects and strings.
    prose.situation = { type: 'array', minItems: 1, maxItems: mode === 'saver' ? 2 : 3, items: { type: 'string' } };
    prose.details = { type: 'array', minItems: 1, maxItems: mode === 'saver' ? 2 : 3, items: { type: 'string' } };
    schema.value.properties.footsteps.minItems = FOOTSTEP_TARGET_MIN;
    schema.value.properties.footsteps.maxItems = 10;
    schema.value.properties.worldEvents.maxItems = mode === 'saver' ? 2 : 4;
    schema.value.properties.personalEvents.maxItems = 1;
    return schema;
}

function getFootstepRosterRepairSchema(requestCount = FOOTSTEP_TARGET_MIN) {
    const minimum = Math.max(1, Math.min(FOOTSTEP_LIMIT, Number(requestCount) || FOOTSTEP_TARGET_MIN));
    return {
        name: 'RoleplayMapPersonRosterRepair',
        description: 'Additional named individual person signals for an already generated roleplay map.',
        strict: true,
        value: {
            '$schema': 'http://json-schema.org/draft-04/schema#',
            type: 'object',
            properties: {
                footsteps: {
                    type: 'array',
                    minItems: minimum,
                    maxItems: minimum,
                    items: MAP_SCHEMA.value.properties.footsteps.items,
                },
            },
            required: ['footsteps'],
        },
    };
}

function getLocationIconReviewSchema(locationIds = []) {
    const ids = uniqueStrings(locationIds.map(id => String(id || '').trim()).filter(Boolean), 12);
    const count = ids.length;
    return {
        name: 'RoleplayMapLocationIconReview',
        description: 'A focused semantic review of the literal emoji used for each generated map location.',
        strict: true,
        value: {
            '$schema': 'http://json-schema.org/draft-04/schema#',
            type: 'object',
            properties: {
                icons: {
                    type: 'array',
                    minItems: count,
                    maxItems: count,
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', enum: ids },
                            icon: { type: 'string' },
                        },
                        required: ['id', 'icon'],
                    },
                },
            },
            required: ['icons'],
        },
    };
}

const LOCATION_SCHEMA = {
    name: 'RoleplayLocationRefreshModel',
    description: 'A refreshed single location and its nearby activity.',
    strict: true,
    value: {
        '$schema': 'http://json-schema.org/draft-04/schema#',
        type: 'object',
        properties: {
            location: MAP_SCHEMA.value.properties.locations.items,
            events: { type: 'array', items: QUEST_SCHEMA_ITEM },
            footsteps: MAP_SCHEMA.value.properties.footsteps,
        },
        required: ['location', 'events', 'footsteps'],
    },
};

const DISCOVERY_CATEGORIES = ['person', 'creature', 'object', 'message', 'place_change', 'incident'];
const DISCOVERY_CATEGORY_FALLBACK_EMOJI = {
    person: '👤',
    creature: '🐾',
    object: '📦',
    message: '✉️',
    place_change: '🚪',
    incident: '⚠️',
};

const DISCOVERY_ITEM_SCHEMA = {
    type: 'object',
    properties: {
        category: { type: 'string', enum: DISCOVERY_CATEGORIES },
        emoji: { type: 'string' },
        title: { type: 'string' },
        locationName: { type: 'string' },
        focus: { type: 'string' },
        focusContext: { type: 'string' },
        evidenceLevel: { type: 'string', enum: ['confirmed', 'inferred', 'rumor'] },
        observation: { type: 'string' },
        stakes: { type: 'string' },
        interactions: { type: 'array', minItems: 2, maxItems: 3, items: { type: 'string' } },
        participants: { type: 'array', items: { type: 'string' } },
        sourceAnchors: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'string' } },
        motifKey: { type: 'string' },
        continuationOf: { type: 'string' },
    },
    required: ['category', 'emoji', 'title', 'locationName', 'focus', 'focusContext', 'evidenceLevel', 'observation', 'stakes', 'interactions', 'participants', 'sourceAnchors', 'motifKey', 'continuationOf'],
};

function getDiscoverySchema(outputMode = getOutputModeKey()) {
    const mode = normalizeOutputMode(outputMode);
    return {
        name: mode === 'saver' ? 'MapDiscoveriesSaverModel' : 'MapDiscoveriesBasicModel',
        description: 'Concrete interactive discoveries newly revealed around the supplied roleplay map.',
        strict: true,
        value: {
            '$schema': 'http://json-schema.org/draft-04/schema#',
            type: 'object',
            properties: {
                items: {
                    type: 'array',
                    maxItems: mode === 'saver' ? 5 : 7,
                    items: DISCOVERY_ITEM_SCHEMA,
                },
            },
            required: ['items'],
        },
    };
}

function normalizeDiscoveryText(value) {
    return String(value || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^a-z0-9가-힣]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizeLocationBaseName(value) {
    let base = String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
    let previous = '';
    while (base && base !== previous) {
        previous = base;
        base = base.replace(/\s*[\(\[][^\)\]]+[\)\]]\s*$/u, '').trim();
    }
    return normalizeDiscoveryText(base);
}

function findUnambiguousLocationNameMatch(locations = [], searchedName = '') {
    const searchedKey = normalizeDiscoveryText(searchedName);
    if (!searchedKey) return null;
    const exact = (locations || []).find(location => normalizeDiscoveryText(location?.name) === searchedKey);
    if (exact) return exact;

    const searchedBase = normalizeLocationBaseName(searchedName);
    if (!searchedBase) return null;
    const searchedIsQualified = searchedKey !== searchedBase;
    const candidates = (locations || []).filter(location => {
        const locationKey = normalizeDiscoveryText(location?.name);
        const locationBase = normalizeLocationBaseName(location?.name);
        if (!locationKey || !locationBase || locationBase !== searchedBase) return false;
        const locationIsQualified = locationKey !== locationBase;
        return searchedIsQualified !== locationIsQualified;
    });
    return candidates.length === 1 ? candidates[0] : null;
}


function normalizeDiscoveryEvidence(value) {
    const level = String(value || '').trim().toLowerCase();
    return ['confirmed', 'inferred', 'rumor'].includes(level) ? level : 'inferred';
}

function discoveryHasDirectRoleplayAnchor(anchors = []) {
    const recent = getChatSnapshot(10).split(/\n\s*\n/).filter(Boolean);
    // A generated map's own text never counts as direct confirmation.
    return anchors.some(anchor => recent.some(message => discoverySimilarity(anchor, message) >= 0.35));
}

function getDiscoveryEvidenceLabel(value) {
    const level = normalizeDiscoveryEvidence(value);
    const labels = { confirmed: ['✅', 'RP에서 확인'], inferred: ['🧩', '추정'], rumor: ['🗣️', '소문'] };
    const [icon, label] = labels[level];
    return icon + ' ' + localizeMapUiText(label);
}

function normalizeDiscoveryCategory(value) {
    const key = normalizeDiscoveryText(value);
    const exact = DISCOVERY_CATEGORIES.find(category => key === category);
    if (exact) return exact;
    if (/인물|npc|person/.test(key)) return 'person';
    if (/동물|생물|크리처|creature|animal/.test(key)) return 'creature';
    if (/물건|아이템|object|item/.test(key)) return 'object';
    if (/메시지|연락|방문|배달|message|visit|delivery/.test(key)) return 'message';
    if (/장소|변화|place change|place/.test(key)) return 'place_change';
    if (/사건|사고|징후|소동|위험|incident|event|disturbance|hazard|signal/.test(key)) return 'incident';
    return '';
}

const DISCOVERY_EMOJI_FOCUS_RULES = [
    { pattern: /(?:고양이|길고양이|cat)/i, allowed: ['🐈', '🐈‍⬛', '🐱', '🐾'], fallback: '🐈' },
    { pattern: /(?:강아지|(?:검은|하얀|흰|갈색|다친|사나운|길 잃은)\s+개(?:가|는|를|와|과|에게|한테|$|[,.!?])|dog|puppy)/i, allowed: ['🐕', '🐶', '🐾'], fallback: '🐕' },
    { pattern: /(?:박쥐|bat)/i, allowed: ['🦇'], fallback: '🦇' },
    { pattern: /(?:조류|부엉이|올빼미|새끼\s*새|새\s+(?:한|두|세|네)\s*마리|(?:검은|하얀|흰|갈색|작은|다친|길 잃은)\s+새(?:가|는|를|의|떼|$|[,.!?])|(?:^|\s)새(?:가|를|의|떼)|bird|owl)/i, allowed: ['🐦', '🦉', '🦅', '🐥', '🪽', '🐾'], fallback: '🐦' },
    { pattern: /(?:편지|봉투|우편|서신|letter|envelope|mail)/i, allowed: ['✉️', '💌', '📩', '📨', '📧', '📮'], fallback: '✉️' },
    { pattern: /(?:소포|택배|꾸러미|배송 상자|package|parcel)/i, allowed: ['📦', '🎁'], fallback: '📦' },
    { pattern: /(?:출입문|비밀문|문짝|(?:^|\s)문(?:이|은|을|의|과|앞|뒤|틈|손잡이|\s|$)|door|gate)/i, allowed: ['🚪'], fallback: '🚪' },
    { pattern: /(?:열쇠|key)/i, allowed: ['🗝️', '🔑'], fallback: '🗝️' },
    { pattern: /(?:약병|물약|시약|medicine|potion|vial)/i, allowed: ['🧪', '💊', '⚗️'], fallback: '🧪' },
    { pattern: /(?:수첩|일지|(?:^|\s)책(?:이|은|을|의|과|속|\s|$)|book|notebook|journal)/i, allowed: ['📖', '📕', '📓', '📔'], fallback: '📖' },
    { pattern: /(?:전화|휴대전화|메시지|문자|phone|call|text message)/i, allowed: ['📱', '☎️', '📞', '💬'], fallback: '📱' },
    { pattern: /(?:양초|촛불|초의 불꽃|candle)/i, allowed: ['🕯️'], fallback: '🕯️' },
    { pattern: /(?:깃펜|펜촉|만년필|quill|fountain pen)/i, allowed: ['🪶', '🖋️', '✒️'], fallback: '🪶' },
    { pattern: /(?:오크통|술통|맥주통|barrel|cask)/i, allowed: ['🛢️', '🍺'], fallback: '🛢️' },
    { pattern: /(?:그림(?!자)|초상화|벽화|painting|portrait|mural)/i, allowed: ['🖼️'], fallback: '🖼️' },
    { pattern: /(?:불길|화재|불이 붙|fire|flame)/i, allowed: ['🔥', '🧯'], fallback: '🔥' },
];

function normalizeDiscoveryEmoji(value, category, focusText = '') {
    const compact = String(value || '').trim().replace(/\s+/g, '');
    const pictographs = compact.match(/\p{Extended_Pictographic}/gu) || [];
    let graphemeCount = Array.from(compact).length;
    try {
        graphemeCount = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(compact)].length;
    } catch {
        // Array.from remains a conservative fallback in older WebViews.
    }
    let candidate = compact && pictographs.length >= 1 && graphemeCount === 1 && Array.from(compact).length <= 8 && !/[a-z0-9가-힣]/iu.test(compact)
        ? compact
        : (DISCOVERY_CATEGORY_FALLBACK_EMOJI[normalizeDiscoveryCategory(category)] || '🔎');
    const focusRule = DISCOVERY_EMOJI_FOCUS_RULES.find(rule => rule.pattern.test(String(focusText || '')));
    if (focusRule && !focusRule.allowed.includes(candidate)) return focusRule.fallback;

    const normalizedCategory = normalizeDiscoveryCategory(category);
    const abstractMarkers = new Set(['🔎', '🔍', '✨', '⭐', '🌟', '💫', '❓', '❔', '🪢']);
    if (abstractMarkers.has(candidate)) {
        candidate = DISCOVERY_CATEGORY_FALLBACK_EMOJI[normalizedCategory] || '🔎';
    }
    if (normalizedCategory === 'message' && !['✉️', '💌', '📩', '📨', '📧', '📮', '📱', '☎️', '📞', '💬'].includes(candidate)) return '✉️';
    if (normalizedCategory === 'person' && ['🐾', '🐈', '🐕', '🐦', '✉️', '💌', '📦', '🚪', '⚠️'].includes(candidate)) return '👤';
    if (normalizedCategory === 'creature' && ['👤', '✉️', '💌', '📦', '🚪', '⚠️'].includes(candidate)) return '🐾';
    return candidate;
}

function makeDiscoveryFingerprint(item = {}) {
    const people = (item.participants || []).map(normalizeDiscoveryText).filter(Boolean).sort().slice(0, 4).join('+');
    const motif = normalizeDiscoveryText(item.motifKey || item.title).split(' ').slice(0, 12).join(' ');
    const location = normalizeDiscoveryText(item.locationName || item.locationId);
    const focus = normalizeDiscoveryText(item.focus || item.title).split(' ').slice(0, 10).join(' ');
    return [normalizeDiscoveryCategory(item.category), focus, people, location, motif].join('|');
}

function discoveryTextSimilarity(left, right) {
    const a = new Set(normalizeDiscoveryText(left).split(' ').filter(Boolean));
    const b = new Set(normalizeDiscoveryText(right).split(' ').filter(Boolean));
    if (!a.size || !b.size) return 0;
    let overlap = 0;
    a.forEach(token => { if (b.has(token)) overlap += 1; });
    return overlap / (a.size + b.size - overlap);
}

function isDuplicateDiscovery(candidate, previous) {
    if (!candidate || !previous) return false;
    if (makeDiscoveryFingerprint(candidate) === String(previous.fingerprint || makeDiscoveryFingerprint(previous))) return true;
    const sameCategory = normalizeDiscoveryCategory(candidate.category) === normalizeDiscoveryCategory(previous.category);
    const sameLocation = normalizeDiscoveryText(candidate.locationName) === normalizeDiscoveryText(previous.locationName);
    const candidatePeople = new Set((candidate.participants || []).map(normalizeDiscoveryText).filter(Boolean));
    const previousPeople = (previous.participants || previous.focalParticipants || []).map(normalizeDiscoveryText).filter(Boolean);
    const sharedPerson = previousPeople.some(person => candidatePeople.has(person));
    const premiseSimilarity = Math.max(
        discoveryTextSimilarity(candidate.motifKey || candidate.title, previous.motifKey || previous.titleKey),
        discoveryTextSimilarity(candidate.title, previous.title || previous.titleKey),
        discoveryTextSimilarity(candidate.observation, previous.observation || previous.body),
    );
    return premiseSimilarity >= 0.62 && ((sameCategory && sameLocation) || sharedPerson);
}

function discoveryContainmentSimilarity(left, right) {
    const a = new Set(normalizeDiscoveryText(left).split(' ').filter(token => token.length > 1));
    const b = new Set(normalizeDiscoveryText(right).split(' ').filter(token => token.length > 1));
    if (!a.size || !b.size) return 0;
    let overlap = 0;
    a.forEach(token => { if (b.has(token)) overlap += 1; });
    return overlap / Math.min(a.size, b.size);
}

function discoverySimilarity(left, right) {
    return Math.max(discoveryTextSimilarity(left, right), discoveryContainmentSimilarity(left, right));
}

function discoveryHasNamedProtagonistFocus(item = {}) {
    const names = [getCurrentUserName(), getCurrentCharacterName()].map(normalizeDiscoveryText).filter(Boolean);
    const focus = normalizeDiscoveryText(item.focus);
    const participants = (item.participants || []).map(normalizeDiscoveryText);
    return names.some(name => focus.includes(name) || participants.includes(name));
}

function discoveryIsCurrentSceneSummary(item = {}, map = {}) {
    if (String(item.locationId || '') !== String(map.currentLocationId || '')) return false;
    const names = [getCurrentUserName(), getCurrentCharacterName()].map(normalizeDiscoveryText).filter(Boolean);
    const focus = normalizeDiscoveryText(item.focus);
    const mentionsProtagonist = names.some(name => focus.includes(name));
    if (!mentionsProtagonist) return false;
    let remainder = ` ${focus} `;
    names.forEach(name => { remainder = remainder.replaceAll(name, ' '); });
    remainder = remainder.replace(/(두 사람|대화|관계|분위기|시선|표정|접촉|상황|사이의|사이|그들|그녀들|그들의|그녀들의)/g, ' ').replace(/\s+/g, ' ').trim();
    remainder = remainder.split(' ').filter(token => token.length > 1).join(' ');
    const concreteExternalState = /(불씨|화재|연기|파손|분실|도난|고장|붕괴|부상|혈흔|잠김|누출|알람|소포|편지|메시지|동물|생물|물건|장치|문|통로|사고|위험)/.test(normalizeDiscoveryText(`${item.focus} ${item.stakes}`));
    return item.category === 'person' || !remainder || (item.category === 'incident' && !concreteExternalState);
}

function discoveryLooksAnonymous(item = {}) {
    const focus = normalizeDiscoveryText(item.focus);
    const title = normalizeDiscoveryText(item.title);
    return /(^| )(?:누군가|정체불명|정체 모를|알 수 없는|이름 모를|낯선 인물|의문의 인물|감시자|그림자)(?: |$)/.test(`${focus} ${title}`);
}

function discoveryLooksLikeRoutineMovement(item = {}) {
    const text = normalizeDiscoveryText(`${item.title} ${item.focus} ${item.observation}`);
    const routine = /(분주한 발걸음|일상적인 이동|평범한 이동|오가는 사람|지나가는 사람|귀가하는|복귀하는|이동 중인 학생|통행 중인)/.test(text);
    const concreteChange = /(갇혀|다쳐|고장|사라져|깨져|잠겨|막혀|연기|화재|혈흔|도난|울려|흔들려|추격|위험|떨어져|찢어져|긴급|도움|충돌)/.test(text);
    return routine && !concreteChange;
}

function discoveryHasUsefulInteractions(interactions = []) {
    const lowValue = /^(지켜보기|관찰하기|무시하기|기다리기|아무것도 하지 않기|지켜본다|관찰한다|무시한다|기다린다)$/;
    return interactions.filter(value => !lowValue.test(normalizeDiscoveryText(value))).length >= 2;
}

function discoveryAnchorsHaveContinuitySupport(sourceAnchors = [], map = {}) {
    const continuity = [];
    (map.locations || []).forEach(location => {
        continuity.push(location.name, location.situation, location.details, ...(location.present || []), ...(location.clues || []));
    });
    (map.footsteps || []).forEach(footstep => continuity.push(footstep.label, footstep.status));
    (map.events || []).forEach(event => continuity.push(event.title, event.summary, event.details));
    continuity.push(getCharacterSummary(), getPersonaSummary(), ...getChatSnapshot(10).split(/\n\s*\n/));
    const usable = continuity.filter(Boolean);
    return sourceAnchors.some(anchor => usable.some(source => discoverySimilarity(anchor, source) >= 0.18));
}

function discoveryMatchesExistingMapContent(item, map) {
    const candidate = `${item.title} ${item.focus} ${item.observation} ${item.stakes}`;
    const location = (map.locations || []).find(entry => entry.id === item.locationId);
    const locationTexts = [location?.situation, location?.details].filter(Boolean);
    if (locationTexts.some(text => discoverySimilarity(candidate, text) >= 0.72)) return 'current location retelling';

    const questDuplicate = (map.events || []).some(event => {
        const eventText = `${event.title || ''} ${event.summary || ''} ${event.details || ''}`;
        return discoverySimilarity(candidate, eventText) >= 0.68;
    });
    if (questDuplicate) return 'existing quest duplicate';

    const focus = normalizeDiscoveryText(item.focus);
    const footstepDuplicate = (map.footsteps || []).some(footstep => {
        const label = normalizeDiscoveryText(footstep.label);
        if (!label || !(focus === label || focus.startsWith(`${label} `))) return false;
        return discoverySimilarity(item.observation, footstep.status) >= 0.74;
    });
    if (footstepDuplicate) return 'existing footstep duplicate';

    const recentMessages = getChatSnapshot(10).split(/\n\s*\n/).filter(Boolean);
    if (recentMessages.some(text => discoverySimilarity(candidate, text) >= 0.78)) return 'recent roleplay retelling';
    return '';
}

function discoveryFingerprintParts(item = {}) {
    return {
        id: String(item.id || item.historyId || ''),
        fingerprint: item.fingerprint || makeDiscoveryFingerprint(item),
        category: normalizeDiscoveryCategory(item.category),
        focus: String(item.focus || item.title || ''),
        focalParticipants: (item.participants || []).slice(0, 4),
        locationName: String(item.locationName || ''),
        motifKey: String(item.motifKey || item.title || ''),
        evidenceLevel: normalizeDiscoveryEvidence(item.evidenceLevel),
        titleKey: normalizeDiscoveryText(item.title),
        observation: stripLong(item.observation || item.body || '', 320),
        stakes: stripLong(item.stakes || '', 160),
        createdAt: nowStamp(),
        outcome: String(item.outcome || 'shown'),
    };
}

function normalizeDiscoveries(raw, map, history = [], outputMode = getOutputModeKey()) {
    if (!isValidMapData(map)) throw new Error('주변 발견을 연결할 지도 정보가 없습니다.');
    const mode = normalizeOutputMode(outputMode);
    const maximum = mode === 'saver' ? 5 : 7;
    const source = Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw?.discoveries) ? raw.discoveries : []);
    const locationById = new Map(map.locations.map(location => [String(location.id), location]));
    const locationByName = new Map(map.locations.map(location => [normalizeDiscoveryText(location.name), location]));
    const candidates = [];
    const rejected = [];
    const stamp = Date.now();
    const historyIds = new Map((history || []).filter(entry => entry?.id).map(entry => [String(entry.id), entry]));

    for (let index = 0; index < source.length; index++) {
        const item = source[index];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            rejected.push({ index, reason: 'invalid object' });
            continue;
        }
        const location = locationById.get(String(item.locationId || ''))
            || locationByName.get(normalizeDiscoveryText(item.locationName));
        const title = String(item.title || '').replace(/\s+/g, ' ').trim();
        const focus = String(item.focus || item.subject || '').replace(/\s+/g, ' ').trim();
        const focusContext = String(item.focusContext || item.subjectContext || item.identity || '').replace(/\s+/g, ' ').trim();
        const observation = String(item.observation || item.body || item.scene || item.details || '').replace(/\s+/g, ' ').trim();
        const stakes = String(item.stakes || item.unresolvedState || item.consequence || '').replace(/\s+/g, ' ').trim();
        const interactions = uniqueStrings(item.interactions || item.actions || item.options || [], 3).filter(value => value.length >= 3 && value.length <= 100);
        const rawParticipants = Array.isArray(item.participants) ? item.participants : (Array.isArray(item.people) ? item.people : []);
        const rawAnchors = Array.isArray(item.sourceAnchors) ? item.sourceAnchors : (Array.isArray(item.anchors) ? item.anchors : (Array.isArray(item.references) ? item.references : []));
        const participants = uniqueStrings(rawParticipants, 8);
        const sourceAnchors = uniqueStrings(rawAnchors, 4);
        const category = normalizeDiscoveryCategory(item.category);
        const claimedEvidence = normalizeDiscoveryEvidence(item.evidenceLevel);
        const evidenceLevel = claimedEvidence === 'confirmed' && !discoveryHasDirectRoleplayAnchor(sourceAnchors) ? 'inferred' : claimedEvidence;
        if (!category) {
            rejected.push({ index, reason: 'unsupported or abstract category' });
            continue;
        }
        if (!location || !title || !focus || !focusContext || !observation || !stakes) {
            rejected.push({ index, reason: !location ? 'unknown location' : (!title ? 'empty title' : (!focus ? 'empty focus' : (!focusContext ? 'empty focus context' : (!observation ? 'empty observation' : 'empty stakes')))) });
            continue;
        }
        if (observation.length < 60 || stakes.length < 12 || sourceAnchors.length < 1 || !discoveryHasUsefulInteractions(interactions)) {
            rejected.push({ index, reason: observation.length < 60 ? 'observation too thin' : (stakes.length < 12 ? 'stakes too thin' : (sourceAnchors.length < 1 ? 'missing source anchor' : 'no useful interactions')) });
            continue;
        }
        const continuationOf = String(item.continuationOf || '').trim();
        const continuedEntry = continuationOf ? historyIds.get(continuationOf) : null;
        if (continuationOf && !continuedEntry) {
            rejected.push({ index, reason: 'unknown continuation id', continuationOf });
            continue;
        }
        const normalized = {
            id: `discovery-${stamp}-${index + 1}-${safeId(title, 'scene')}`,
            type: 'discovery',
            category,
            emoji: normalizeDiscoveryEmoji(item.emoji, category, `${title} ${focus} ${focusContext}`),
            title,
            locationId: location.id,
            locationName: location.name,
            focus,
            focusContext,
            evidenceLevel,
            observation,
            stakes,
            interactions,
            participants,
            sourceAnchors,
            motifKey: String(item.motifKey || title).replace(/\s+/g, ' ').trim(),
            continuationOf,
            createdAt: nowStamp(),
        };
        if (discoveryLooksAnonymous(normalized)) {
            rejected.push({ index, reason: 'anonymous watcher or subject' });
            continue;
        }
        if (discoveryLooksLikeRoutineMovement(normalized)) {
            rejected.push({ index, reason: 'routine movement only' });
            continue;
        }
        if (discoveryIsCurrentSceneSummary(normalized, map)) {
            rejected.push({ index, reason: 'current protagonist scene summary' });
            continue;
        }
        if (!discoveryAnchorsHaveContinuitySupport(normalized.sourceAnchors, map)) {
            rejected.push({ index, reason: 'unsupported source anchors' });
            continue;
        }
        const existingMatch = discoveryMatchesExistingMapContent(normalized, map);
        if (existingMatch) {
            rejected.push({ index, reason: existingMatch });
            continue;
        }
        if (continuedEntry) {
            const relatedContinuation = normalizeDiscoveryText(continuedEntry.locationName) === normalizeDiscoveryText(normalized.locationName)
                || discoverySimilarity(continuedEntry.focus || '', normalized.focus) >= 0.45
                || discoverySimilarity(continuedEntry.motifKey || '', normalized.motifKey) >= 0.45;
            if (!relatedContinuation || discoverySimilarity(continuedEntry.observation || '', normalized.observation) >= 0.82) {
                rejected.push({ index, reason: !relatedContinuation ? 'unrelated continuation' : 'unchanged continuation', continuationOf });
                continue;
            }
        }
        normalized.fingerprint = makeDiscoveryFingerprint(normalized);
        const repeatedInBatch = candidates.some(previous => isDuplicateDiscovery(normalized, previous));
        const repeatedInHistory = !normalized.continuationOf && (history || []).some(previous => isDuplicateDiscovery(normalized, previous));
        const repeated = repeatedInBatch || repeatedInHistory;
        if (repeated) {
            rejected.push({ index, reason: 'duplicate', fingerprint: normalized.fingerprint });
            continue;
        }
        candidates.push(normalized);
    }

    const accepted = [];
    const usedCategories = new Set();
    const categoryCounts = new Map();
    const locationCounts = new Map();
    let protagonistFocused = 0;
    const canSelect = (item, distinctCategoryPass) => {
        if (accepted.length >= maximum) return false;
        if (distinctCategoryPass && usedCategories.has(item.category)) return false;
        if ((categoryCounts.get(item.category) || 0) >= 2) return false;
        if ((locationCounts.get(item.locationId) || 0) >= 2) return false;
        if (discoveryHasNamedProtagonistFocus(item) && protagonistFocused >= 1) return false;
        return true;
    };
    const select = item => {
        accepted.push(item);
        usedCategories.add(item.category);
        categoryCounts.set(item.category, (categoryCounts.get(item.category) || 0) + 1);
        locationCounts.set(item.locationId, (locationCounts.get(item.locationId) || 0) + 1);
        if (discoveryHasNamedProtagonistFocus(item)) protagonistFocused += 1;
    };
    candidates.forEach(item => { if (canSelect(item, true)) select(item); });
    candidates.forEach(item => { if (!accepted.includes(item) && canSelect(item, false)) select(item); });

    if (rejected.length) {
        pushDebugLog('discovery.normalize.discarded', '중복되거나 실제 발견으로 사용할 수 없는 항목을 제외했습니다.', { rejected, accepted: accepted.length });
    }
    if (!accepted.length) throw new Error('사용할 수 있는 구체적인 발견을 읽지 못했습니다.');
    return accepted;
}

function appendDiscoveryHistory(memory, items) {
    const next = (items || []).map(discoveryFingerprintParts);
    const seen = new Set();
    memory.discoveryHistory = [...next, ...(memory.discoveryHistory || [])]
        .filter(entry => {
            const key = String(entry?.fingerprint || '');
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .slice(0, DISCOVERY_HISTORY_LIMIT);
}

function reconcileTransientDiscoveries(memory, map) {
    if (!memory || !isValidMapData(map) || !Array.isArray(memory.discoveries)) return;
    const byId = new Map(map.locations.map(location => [String(location.id), location]));
    const byName = new Map(map.locations.map(location => [normalizeDiscoveryText(location.name), location]));
    memory.discoveries = memory.discoveries.map(item => {
        const location = byId.get(String(item.locationId || ''))
            || byName.get(normalizeDiscoveryText(item.locationName));
        return location ? { ...item, locationId: location.id, locationName: location.name } : null;
    }).filter(Boolean);
}

function updateDiscoveryHistoryOutcome(memory, discovery, outcome) {
    const fingerprint = discovery?.fingerprint || makeDiscoveryFingerprint(discovery || {});
    const entry = (memory.discoveryHistory || []).find(item => item?.fingerprint === fingerprint);
    if (entry) entry.outcome = String(outcome || entry.outcome || 'shown');
}

function getDiscoveryCategoryIcon(category) {
    return DISCOVERY_CATEGORY_FALLBACK_EMOJI[normalizeDiscoveryCategory(category)] || '🔎';
}

function buildDiscoveryPrompt(outputMode = getOutputModeKey()) {
    const memory = ensureMemory();
    const mode = normalizeOutputMode(outputMode);
    const config = OUTPUT_MODE_CONFIGS[mode];
    const map = memory.map;
    const mapContext = (map?.locations || []).map(location => {
        const footsteps = (map.footsteps || [])
            .filter(footstep => footstep.locationId === location.id && isRenderableMapFootstep(footstep))
            .map(footstep => `${footstep.label}: ${footstep.status}`);
        return `- ${location.name}\n  Known baseline: ${stripLong(location.situation, 300)}\n  Additional known details: ${stripLong(location.details, 220)}\n  Present: ${(location.present || []).join(', ') || '(none visible)'}\n  Movement already represented by footsteps: ${footsteps.join(' / ') || '(none)'}\n  Existing local anchors: ${(location.clues || []).join(' / ') || '(none)'}`;
    }).join('\n');
    const existingQuests = (map?.events || []).map(event => {
        const location = (map.locations || []).find(entry => entry.id === event.locationId);
        return `- ${event.title} @ ${location?.name || event.locationId || '(unknown)'}: ${stripLong(`${event.summary || ''} ${event.details || ''}`, 260)}`;
    }).join('\n');
    const history = (memory.discoveryHistory || []).slice(0, DISCOVERY_HISTORY_LIMIT).map(entry => ({
        id: entry.id,
        category: entry.category,
        focus: entry.focus,
        focalParticipants: entry.focalParticipants,
        locationName: entry.locationName,
        motifKey: entry.motifKey,
        titleKey: entry.titleKey,
        observation: entry.observation,
        stakes: entry.stakes,
        outcome: entry.outcome,
    }));
    return `
Create ${config.discoveryRange} distinct discoveries that become newly visible around the supplied roleplay map.

A discovery is one concrete person, creature, object, message, changed place, or sign of an incident that is not yet represented by the returned locations, footsteps, or quests. Treat the map, recent roleplay, character card, and persona as continuity evidence. Every result adds one new external state that follows from that evidence.

Every discovery must answer five practical questions:
1. focus and focusContext: exactly what was found, who or what it is, and why it belongs at this location;
2. evidenceLevel: choose "confirmed" only for details explicitly seen, said, or established in the supplied recent roleplay. Use "rumor" for second-hand claims and "inferred" for AI conjecture or plausible off-screen states. A previous AI-generated map alone cannot confirm a new discovery.
3. observation: what is visibly or audibly happening now, in 2 to 4 natural ${getMapNarrativeLanguage()} sentences with concrete sensory and behavioral details;
4. stakes: the concrete near-future change that will occur at this place if nobody intervenes;
5. interactions: 2 to 3 materially different things a character could attempt, inspect, ask, move, help, stop, open, follow, repair, deliver, or otherwise engage with.

Use sourceAnchors for 1 to 4 confirmed continuity facts that support the discovery. These are internal grounding data, so keep them concise and factual. Give every item one relevant, intuitive emoji for its actual focus, such as 🐈 or 🐾 for an animal, 💌 or ✉️ for a letter, 👤 or a fitting person emoji for a person, 🚪 for a door, or 📦 for a parcel. The emoji is a miniature label for the literal focus: a reader should be able to guess what was found without a category legend.

Set allocation:
- Use only person, creature, object, message, place_change, and incident categories.
- Use as many distinct categories, focal subjects, locations, and premises as the supplied continuity supports before repeating a category.
- Prefer a physically varied set with different practical roles: for example a living subject, a communication or delivery, a usable or misplaced object, a changed access point, or an incident already beginning. Choose only forms supported by the supplied continuity, and avoid filling the set with several similar loose props or decorative oddities.
- Choose the literal focus first, then assign the matching category and a single emoji that depicts that focus rather than its mood, importance, or effect.
- No location receives more than two discoveries.
- At most one discovery directly focuses on the Current user or Current character. Allocate the remaining discoveries to surrounding named people, specific creatures, known objects, incoming messages or visitors, changed places, and active incident signs elsewhere on the map.
- A person discovery contains a specific new problem, decision, exchange, mistake, opportunity, or change beyond that person's already shown location and movement.
- A newly introduced person has a specific name or clearly identified role, a concrete reason to be here now, and enough identity in focusContext for the user to understand them immediately.
- Ordinary movement and atmosphere stay in the map and footsteps. A discovery adds a concrete subject, a changing state, and useful ways to interact.

Use continuationOf only when this is a changed continuation of one exact discovery id supplied in Recent discovery history. Otherwise return an empty string. A continuation must advance that earlier state rather than repeat it.

Return category, emoji, title, locationName, focus, focusContext, evidenceLevel, observation, stakes, interactions, participants, sourceAnchors, motifKey, and continuationOf for every item. Internal IDs, marker placement, and roleplay reflection text are added locally.

Current user: ${getCurrentUserName()}
Current character: ${getCurrentCharacterName()}

[Current area]
Region: ${map?.regionName || ''}
Time: ${map?.timeHint || ''}
${mapContext || '(no locations)'}

[Quests already represented on the map]
${existingQuests || '(none)'}

[Reflected context]
${buildActiveInjectionSummary() || '(none)'}

[Recent discovery history]
${wireJson(history, 2)}

[Character card]
${getCharacterSummary() || '(unavailable)'}

[Persona]
${getPersonaSummary() || '(unavailable)'}

[Recent roleplay]
${getChatSnapshot(10) || '(no recent roleplay)'}

Return JSON only.`;
}

const FOOTSTEP_PROFILE_SCHEMA = {
    name: 'RoleplayPersonStatusModel',
    description: 'A localized character status card grounded in the supplied roleplay.',
    strict: true,
    value: {
        '$schema': 'http://json-schema.org/draft-04/schema#',
        type: 'object',
        properties: {
            name: { type: 'string' },
            gender: { type: 'string' },
            age: { type: 'string' },
            ageBasis: { type: 'string' },
            characterInfo: { type: 'string' },
            currentMood: { type: 'string' },
            currentLocation: { type: 'string' },
            currentActivity: { type: 'string' },
            relationshipWithUser: { type: 'string' },
            lastEncounterWithUser: { type: 'string' },
            currentTask: { type: 'string' },
            thoughts: { type: 'string' },
            pocketContents: { type: 'array', items: { type: 'string' } },
            hooks: { type: 'array', items: { type: 'string' } },
            injectionText: { type: 'string' },
        },
        required: ['name', 'gender', 'age', 'ageBasis', 'characterInfo', 'currentMood', 'currentLocation', 'currentActivity', 'relationshipWithUser', 'lastEncounterWithUser', 'currentTask', 'thoughts', 'pocketContents', 'hooks', 'injectionText'],
    },
};


function getMapPromptSources() {
    return {
        character: getCharacterSummary(),
        persona: getPersonaSummary(),
        roleplay: getChatSnapshot(10),
    };
}

function buildMapPrompt(outputMode = getOutputModeKey(), sources = getMapPromptSources()) {
    const mode = normalizeOutputMode(outputMode);
    const config = OUTPUT_MODE_CONFIGS[mode];
    const densityRules = mode === 'saver'
        ? `Choose 4 to 7 locations. Write situation as 1 to 2 connected prose passages and details as 1 to 2 complementary passages. Keep the scene economical but lived-in; let actual events and the character of each place determine its length, not a sentence quota.`
        : `Create 6 to 9 locations. Write situation as 1 to 3 connected prose passages and details as 1 to 3 complementary passages. One complete passage can carry a quiet location; use the additional space for busy or tense scenes. Each passage may contain multiple natural sentences.`;
    const questAllocation = mode === 'saver'
        ? '- worldEvents: exactly 2 independent parallel-world quests.\n- personalEvents: 0 or 1 protagonist-linked quest.\n- Total: 2 to 3 quests.'
        : '- worldEvents: 3 to 4 independent parallel-world quests.\n- personalEvents: 0 or 1 protagonist-linked quest.\n- Total: 3 to 5 quests.';
    return `
Map the supplied roleplay as one continuous, simultaneous world snapshot and playable expansion. Everything newly invented on the map is a proposal the user may select. Within the map, give new places, characters, institutions, records, incidents and rewards concrete details and definite states.

Output density:
- Mode: ${config.label}
- Locations: ${config.locationRange}
- Quest allocation:
${questAllocation}
- Every quest summary and details field: 3 to 5 complete ${getMapNarrativeLanguage()} sentences each
${densityRules}

Map structure:
- Anchor regionName to the protagonists' current scene. Use established in-area landmarks as anchors and add distinctive reachable places where they make the map more playable. Avoid duplicate names for the same place. Keep remote destinations, their landmarks, and any objectively out-of-area venue out of locations. Spend spare room on observable local detail, not a wider map.
- An open map may discover unnamed places inside the stated area. For each pin, check whether a person can reach it within the stated access boundary. A place known only by a message, view, crossing, or travel beyond that boundary belongs in local dialogue or a clue, never as its own pin. A nearby view of a remote place is a distinct local pin only if the viewpoint itself is reachable. Use fewer pins if necessary; never pad the list with unreachable places.
- Test the physical place denoted by each location.name before writing its entry. If the scene at that name would have to be described from somewhere else, it is a reference, not a mapped scene. Put the observation in the accessible place from which it is made. Do not give the observed place a map entry, even an empty one.
- Copy the current confirmed clock time into timeHint. If the interval to an event is not explicitly stated, give its stated time separately without estimating an interval. Use the known phase if no clock time is given.
- worldSummary describes the active area in 1 to 2 ${getMapNarrativeLanguage()} sentences.
- currentLocationName exactly matches one returned location name.
- Every location has a specific in-world name, one literal emoji icon, a situation, details, present, and clues. Choose icons only after comparing all returned places. Each icon directly depicts the place's defining function, characteristic object, or physical identity. Semantic accuracy comes first; use a distinct icon only when an equally direct alternative exists.
- Footstep locationName exactly matches a returned location; status shows concrete visible activity.
- Each quest supplies title, exact returned locationName, summary, details, and reward.

Location writing:
- Keep each recurring person in one location and preserve the display spelling used in the roleplay.
- present contains only people or groups physically visible at that exact place and moment, from 0 to 6 entries.
- Describe visible groups in one ${getMapNarrativeLanguage()} phrase with group type, activity or position, and approximate count.
- situation is a sequence of short, connected prose passages that will be displayed as one paragraph. Make each passage lead naturally into the next through a specific action, physical constraint, person, or change in the ongoing scene. Vary sentence rhythm and focus; this is a living place, not an inventory of furnishings or sensations.
- details adds a complementary view of the same place and moment through the most meaningful local beat, exchange, trace, risk, expectation, or change. Its passages also read together naturally; do not retell situation.
- Choose sensory details only when they sharpen the current action or atmosphere. There is no fixed checklist of lighting, smell, sound, surfaces, or movement to complete.
- Place named people through visible posture, movement, work, dialogue, objects, attention, avoidance, or interaction. When the same individual appears in more than one field, align that person's actions across situation, present, footsteps, and quests.
- Quiet places remain playable through a concrete routine, object, expectation, interruption, or unsettled detail. Busy places remain readable through the visible flow of people and competing activity.
- clues are short locally observable anchors that can help continue a scene.
- Preserve one brief anchor for the active unresolved purpose of the current scene, when the supplied roleplay establishes one. Place it once in that location's details or clues, even in saver mode. Keep its established history and unresolved status clear. An invented clue or discovery can offer a way forward while leaving the protagonists’ response and the actual resolution open.

Footstep selection:
- Footsteps are a selected set of 6 to 10 named individual person signals across the whole map. Each item represents exactly one identifiable person.
- Choose candidates in this order: established supporting named characters who pass the current-region and current-time presence test below; named actors involved in returned events or quests; then newly created named minor NPCs suited to the current world.
- If fewer than six are grounded, add minor locals to reach six. Give each a fitting proper name, modest role, visible action, and one map location. Do not invent prior ties to the protagonists.
- label contains only the proper name, or the proper name plus one short established title. Do not use ???, a count, an activity phrase, a generic role such as "student" or "guard", a crowd, a group, or an animal group as a label.
- Distribute the selected people across the returned map. When at least four locations are returned, use at least four locations for footsteps; the protagonists and people in the current scene must not consume the whole roster.
- Keep groups and activity-only descriptions in present or place prose. Select individuals independently of present. Respect physically empty or closed locations, even when adding minor NPCs.

Quest writing:
- The protagonists are the Current user and Current character named below. The protagonists' current activity belongs in currentLocationName, location.situation, and location.details.
- Across both quest arrays, use returned locations other than currentLocationName and assign at most one quest to each location.
- Every worldEvents quest is already unfolding at another returned location during the same time period. Its causal chain begins with a secondary character, named group, institution, community, environment, organization, or local system rather than the protagonists' latest conversation.
- Give each world quest an actor, immediate goal, obstacle, consequence if unresolved, and a believable way to hear, encounter, join, help, oppose, investigate, compete, or negotiate.
- Prefer established secondary characters, groups, places, and unresolved world facts from the supplied continuity. When a new actor is useful, give that actor a specific name or clearly identified group role suited to the current setting.
- Vary world quests across local plans, commissions, contests, institutional or environmental changes, and social or practical opportunities.
- Every worldEvents quest continues through its own actors and circumstances whether or not the protagonists arrive. Vary the central actor, location, objective, obstacle, tone, and kind of choice.
- Describe the actors' next move if nobody intervenes, then give an opening the user may observe, join, or pass by. Write approaches as offers and possibilities. Leave the user's movement, answer, acceptance, and help undecided.
- Use personalEvents only for a new unresolved external decision caused by a confirmed earlier protagonist action, shown through a named actor or group responding elsewhere. Keep completed goals and settled debts closed. Return [] when no such consequence is established.
- Keep purely observational activity in location prose.
- reward names a concrete, usable result that the people or situation can plausibly provide: a named item, key, equipment, access or use right, specific invitation or appointment, defined role or authority, one favor from a named NPC, or evidence or information with a clear subject and source.
- Tie the reward to the action that earns it and to an actor who can actually grant it. For information, titles, permits or access, name what they let someone find or do and where or when they matter. You may invent a giver, their authority and a rare or consequential payoff when they fit the setting. State the condition the player would need to fulfill; selection by itself does not award anything.
- A shortcut needs a concrete route, destination, use, and an actor able to offer it. If the scene does not establish those, use a useful local item or favor the on-scene actor plausibly controls.
- An investigation can introduce a concealed register, a specific witness or a sealed report with definite contents. A named steward may offer a signed warrant to inspect it after the terms are met. Use that specificity to give the scene stakes, and leave the characters to discover the truth through play.

Names and continuity:
- Write descriptive content in natural ${getMapNarrativeLanguage()} while preserving established character and place names in their current display form.
- Use confirmed roleplay facts first, then card and persona. Keep rumor, inference, and proposed outcomes provisional.
- Treat source-confirmed facts, explicitly unresolved history, and new map proposals as distinct. Invent from gaps in the setting: a report may be missing, withheld, filed, or revealed as a new scene. Never assert that existing RP already confirmed a detail unless the source says so, or claim that the protagonists already took a proposed action or received its reward.
- In prose, present, footsteps, and quests, use an established named person only if recent RP, card, or persona establishes a concrete reason for their physical presence in the mapped region now: observation, confirmed movement, current duty or event, or a time-specific routine. Relationships, history and rumor do not establish presence. Prefer an in-area minor local if needed.
- If the latest scene puts a named person outside the map or says they have not returned, keep them off-map. Do not invent their return, a new message from them, or their participation as a quest actor or reward giver. On-scene actors can pursue this lead and new clues without moving the absent person back into the scene.
- Preserve narratively established anonymity.
- Return schema fields only; IDs, status, title, links, visibility, and RP text are added locally.

Current user: ${getCurrentUserName()}
Current character: ${getCurrentCharacterName()}

[Character card]
${sources.character || '(unavailable)'}

[Persona]
${sources.persona || '(unavailable)'}

[Recent roleplay]
${sources.roleplay || '(no recent roleplay)'}

Final continuity check before JSON: In the current location, include a short clue naming the object or question the protagonists are actively dealing with and what remains unresolved, if the latest roleplay establishes it. Keep the clue there even if another local problem is visibly louder. Keep only locations accessible within the active mapped area. An explicitly empty place has no named signals. Do not revive a completed goal or count a rumored arrival as present. When the situation and details arrays are joined into paragraphs, the prose must remain fluid, specific, and playable rather than a numbered sensory checklist. Vary sentence lengths and link observations through action and cause. Cut reiterated action, repeated motifs, and decorative qualifiers. Keep a closed location empty. For each location, match the situation passage count in the schema. Before returning either quest array, check that all destinations are different from currentLocationName and their actors are in the area. If a quest has no eligible destination, write the current-place activity in location prose and choose a different local quest. Make the actor, reward and condition concrete. Preserve prior established facts and the user’s freedom to observe, participate or pass.`;
}

function buildLocationIconReviewPrompt(map, targetLocationIds = []) {
    const requestedIds = uniqueStrings((Array.isArray(targetLocationIds) ? targetLocationIds : []).map(id => String(id || '').trim()).filter(Boolean), 12);
    const targetIds = requestedIds.length
        ? requestedIds
        : (Array.isArray(map?.locations) ? map.locations : []).map(location => String(location?.id || '')).filter(Boolean);
    const targetSet = new Set(targetIds);
    const locations = (Array.isArray(map?.locations) ? map.locations : []).map(location => ({
        id: String(location?.id || ''),
        name: String(location?.name || ''),
        currentIcon: String(location?.icon || '📍'),
        situation: stripLong(location?.situation || '', 180),
        details: stripLong(location?.details || '', 120),
        reviewRequired: targetSet.has(String(location?.id || '')),
    }));
    const context = {
        regionName: stripLong(map?.regionName || '', 100),
        timeHint: stripLong(map?.timeHint || '', 100),
        worldSummary: stripLong(map?.worldSummary || '', 180),
        targetLocationIds: targetIds,
        locations,
    };
    return `
Review only the literal emoji assigned to the generated roleplay-map locations below.

Rules:
- Read every location before choosing any icon. Use the location name together with its situation and details.
- Each icon directly depicts the place's defining function, characteristic object, or physical identity.
- Represent the place itself, rather than a temporary person, action, incident, mood, clue, importance marker, or interface concept.
- Keep a current icon when it is already a direct semantic match.
- Semantic accuracy comes first. Use a different icon for another place only when an equally direct alternative exists. If changing it would make the meaning less accurate, repeating an icon is allowed.
- Compare every supplied location, but return only targetLocationIds. Return each target id exactly once with one literal emoji and no words or explanation.
- Do not change, summarize, or add any location content.

[Generated map locations]
${wireJson(context)}

Return JSON only.`;
}

function applyReviewedLocationIcons(map, raw, targetLocationIds = []) {
    const locations = Array.isArray(map?.locations) ? map.locations : [];
    const rows = Array.isArray(raw?.icons) ? raw.icons : null;
    if (!locations.length || !rows) return false;

    const allLocationIds = new Set(locations.map(location => String(location?.id || '')));
    const requestedIds = uniqueStrings((Array.isArray(targetLocationIds) ? targetLocationIds : []).map(id => String(id || '').trim()).filter(Boolean), 12);
    const expectedIds = new Set(requestedIds.length ? requestedIds : allLocationIds);
    if (!expectedIds.size || rows.length !== expectedIds.size || expectedIds.has('')) return false;
    if ([...expectedIds].some(id => !allLocationIds.has(id))) return false;
    const reviewed = new Map();
    for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
        const id = String(row.id || '').trim();
        const icon = normalizeLiteralEmoji(row.icon, '');
        // 📍 is reserved for the local technical fallback and is not accepted
        // as a completed semantic review result.
        if (!expectedIds.has(id) || reviewed.has(id) || !icon || icon === '📍') return false;
        reviewed.set(id, icon);
    }
    if (reviewed.size !== expectedIds.size) return false;

    for (const location of locations) {
        const id = String(location.id);
        if (reviewed.has(id)) location.icon = reviewed.get(id);
    }
    return true;
}

function buildFootstepRosterRepairPrompt(map, requestCount) {
    const currentLocationName = map?.locations?.find(location => String(location.id) === String(map?.currentLocationId))?.name || '';
    const scope = {
        regionName: map?.regionName || '',
        timeHint: map?.timeHint || '',
        currentLocationName,
    };
    const accepted = (map?.footsteps || []).filter(isRenderableMapFootstep).map(item => ({
        label: item.label,
        locationName: map.locations.find(location => location.id === item.locationId)?.name || '',
        status: item.status || '',
    }));
    const locations = (map?.locations || []).map(location => ({
        name: location.name,
        situation: stripLong(location.situation || '', 260),
        present: (location.present || []).slice(0, 6),
    }));
    const events = (map?.events || []).map(event => ({
        title: event.title || '',
        locationName: map.locations.find(location => location.id === event.locationId)?.name || '',
        summary: stripLong(event.summary || '', 220),
    }));
    return `
The map itself is valid, but its whole-map person roster is short after invalid crowd and activity labels were removed.
Return exactly ${requestCount} additional named individual person signals for the already returned locations.

Selection order:
1. established supporting named characters who appear in the supplied recent roleplay, character card, or persona and have a concrete current-time reason to be physically inside the returned mapped region and one returned location;
2. named actors already involved in the returned locations or quests;
3. newly created named minor NPCs suited to the current world until the requested count is reached.

Rules:
- A relationship, shared history, or known existence in the setting establishes identity only, not current presence. If the supplied sources do not place an established character in this mapped region now through direct observation, confirmed arrival or movement there now, a duty currently being performed there, an event underway there now, or a routine that places the person there at this time, use a local named minor NPC instead.
- Every label is one proper personal name, or a proper name plus one short established title.
- Do not repeat any accepted label below.
- Do not return ???, counts, activity phrases, generic role-only labels, crowds, groups, plural roles, or animal groups.
- A new minor NPC has an ordinary proper name suited to this world, one modest local role, one observable current action, and one exact returned location. Do not invent prior intimacy, shared history, promises, conflicts, or secrets with the protagonists.
- Use exact returned location names. Distribute additions across the map instead of placing all of them in the protagonists' current location.
- Prefer returned locations that do not yet have an accepted person signal.
- status is one concise, concrete ${getMapNarrativeLanguage()} sentence describing what that person is visibly doing now.
- Write labels and status in the display language used by the current roleplay.

[Returned map scope]
${wireJson(scope, 2)}

[Accepted person signals — do not duplicate]
${wireJson(accepted, 2)}

[Returned locations]
${wireJson(locations, 2)}

[Returned events and their possible named actors]
${wireJson(events, 2)}

[Current user]
${getCurrentUserName()}

[Current character]
${getCurrentCharacterName()}

[Character card]
${getCharacterSummary() || '(unavailable)'}

[Persona]
${getPersonaSummary() || '(unavailable)'}

[Recent roleplay]
${getChatSnapshot(10) || '(no recent roleplay)'}

Return JSON only.`;
}

function normalizeFootstepRosterAdditions(raw, map) {
    const source = Array.isArray(raw?.footsteps) ? raw.footsteps : [];
    const locations = Array.isArray(map?.locations) ? map.locations : [];
    const locationByName = new Map(locations.map(location => [String(location.name || '').trim().toLowerCase(), location]));
    const validLocationIds = new Set(locations.map(location => String(location.id || '')));
    const out = [];
    const seenNames = new Set((map?.footsteps || []).map(item => exactPresentTextKey(item.label)));

    for (const item of source) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const label = simplifyFootstepLabel(item.label || item.name || item.person || '');
        if (!isNamedMapSignalLabel(label)) continue;
        const key = exactPresentTextKey(label);
        if (!key || seenNames.has(key)) continue;
        const directId = String(item.locationId || '');
        const namedLocation = locationByName.get(String(item.locationName || item.location || item.place || '').trim().toLowerCase());
        const locationId = validLocationIds.has(directId) ? directId : String(namedLocation?.id || '');
        if (!locationId) continue;
        seenNames.add(key);
        out.push({
            id: `repair-foot-${safeId(label)}-${safeId(locationId)}-${out.length + 1}`,
            label,
            locationId,
            status: String(item.status || item.activity || '현재 위치에서 맡은 일을 하고 있다.'),
            visibleName: true,
        });
        if (out.length >= FOOTSTEP_LIMIT) break;
    }
    return out;
}

async function repairFootstepRosterIfNeeded(map, outputMode, job) {
    if (!map) return map;
    const currentCount = (map.footsteps || []).length;
    const representedLocations = new Set((map.footsteps || []).map(item => item.locationId).filter(Boolean));
    const spreadTarget = Math.min(4, (map.locations || []).length);
    const spreadMissing = Math.max(0, spreadTarget - representedLocations.size);
    const rosterMissing = Math.max(0, FOOTSTEP_TARGET_MIN - currentCount);
    if (!rosterMissing && !spreadMissing) return map;
    if (currentCount >= FOOTSTEP_LIMIT) return map;
    const requestCount = Math.min(
        FOOTSTEP_LIMIT - currentCount,
        Math.max(rosterMissing ? rosterMissing + 2 : 0, spreadMissing),
    );
    const schema = getFootstepRosterRepairSchema(requestCount);
    pushDebugLog('map.people.repair.start', '이름 있는 지도 인물이 부족해 단역 인물 보충을 시작합니다.', {
        accepted: currentCount,
        missing: rosterMissing,
        spreadMissing,
        requested: requestCount,
        outputMode,
    });

    try {
        const rawText = await generateQuietWithSelectedProfile(
            buildFootstepRosterRepairPrompt(map, requestCount),
            schema,
            {
                maxTokens: FOOTSTEP_REPAIR_MAX_TOKENS,
                signal: job?.controller?.signal,
                connectionProfile: job?.connectionProfile,
                job,
            },
        );
        if (job) assertCurrentMapGeneration(job);
        const parsed = parseJson(rawText, 'map.people.repair');
        if (!parsed) throw new Error('인물 보충 응답을 JSON으로 읽지 못했습니다.');
        const additions = normalizeFootstepRosterAdditions(parsed, map);
        for (const addition of additions) {
            const location = map.locations.find(item => item.id === addition.locationId);
            if (!location) continue;
            location.present = uniquePresentStrings([addition.label, ...(location.present || [])], 6);
        }
        map.footsteps = synthesizeFootsteps(
            map,
            map.locations,
            [...(map.footsteps || []), ...additions],
            map.currentLocationId,
            new Map(),
        );
        pushDebugLog(
            map.footsteps.length >= FOOTSTEP_TARGET_MIN ? 'map.people.repair.success' : 'map.people.repair.partial',
            map.footsteps.length >= FOOTSTEP_TARGET_MIN
                ? '이름 있는 지도 인물 보충을 완료했습니다.'
                : '보충 응답에서 사용할 수 없는 항목을 제외해 목표 인원에 미치지 못했습니다.',
            { accepted: map.footsteps.length, additions: additions.length, target: FOOTSTEP_TARGET_MIN },
        );
    } catch (error) {
        if (isMapGenerationCancelledError(error) || job?.controller?.signal?.aborted) throw error;
        pushDebugLog('map.people.repair.error', '인물 보충 요청에 실패해 먼저 생성된 유효 인물만 유지합니다.', {
            accepted: map.footsteps?.length || 0,
            error: serializeForDebug(error),
        });
    }
    return map;
}

function buildLocationRefreshPrompt(location) {
    const memory = ensureMemory();
    return `
Re-observe one existing roleplay location using the supplied current continuity. Return only the refreshed location, zero or one quest for that location, and the people movement signals visible there.

Location to preserve: ${location.name}

Writing requirements:
- location.name remains exactly ${location.name}.
- Write natural ${getMapNarrativeLanguage()} while preserving established character and place names in their current display form.
- location.situation is one coherent, natural ${getMapNarrativeLanguage()} scene paragraph. Weave recognizable physical space, relevant atmosphere, people, their ongoing activity, and immediate tension into connected prose. Let the activity and complexity of this location determine length; do not pad to hit a sentence count.
- location.details is a complementary natural paragraph from another angle in the same place and moment. Develop a distinct meaningful action, exchange, trace, or clue without repeating a sensory inventory.
- location.present contains 0 to 6 people or complete group descriptions physically visible here.
- location.clues contains short locally observable anchors.
- Each footstep uses one individual person's proper name, or a proper name plus one short established title; locationName remains ${location.name}, and status gives that individual's concrete visible activity.
- Footsteps are a selected subset of the individuals at this location. Crowd, group, counted-person, animal-group, and plural role descriptions remain in location.present, and location.present is not copied wholesale into footsteps.
- Do not use ???, a count, an activity phrase, or a generic role as a footstep label. Return fewer footsteps when this one location supports only a small number of named individuals.
- Keep the protagonists' activity already under way in location.situation and location.details.
- Return zero or one quest. Include one only when a separate named person or group at this location has a specific aim, obstacle, consequence, and unresolved entry point through which the protagonists could become involved. Its summary and details each contain 3 to 5 complete ${getMapNarrativeLanguage()} sentences.
- A quest reward is a concrete result the people or situation can plausibly provide: a named item, key, equipment, access or use right, specific invitation or appointment, defined role or authority, one favor from a named NPC, or evidence or information with a clear subject and source.
- Return only schema fields. Internal IDs, status, links, and roleplay reflection text are added locally.

[Location before refresh]
${wireJson(location, 2)}

[Current area memory]
${summarizeMapMemory(memory)}

[Character card]
${getCharacterSummary() || '(unavailable)'}

[Persona]
${getPersonaSummary() || '(unavailable)'}

[Recent roleplay]
${getChatSnapshot(10) || '(no recent roleplay)'}

Return JSON only.`;
}

function buildFootstepProfilePrompt(footstep) {
    const memory = ensureMemory();
    const map = memory.map;
    const location = map?.locations?.find(l => l.id === footstep.locationId);
    const displayName = footstep.visibleName === false ? '???' : footstep.label;
    return `
You are a roleplay map extension. The user clicked one footstep / location signal.
Generate this character status card only now; do not pre-generate it during map generation.

Rules:
- Write ordinary descriptive text in ${getMapNarrativeLanguage()}. Preserve recurring character and place names in the display form used by the current roleplay.
- Write injectionText only in English.
- Footstep name/title: ${displayName}
- Footstep location: ${location?.name || footstep.locationId || 'unknown location'}
- Footstep status hint: ${footstep.status || 'movement is faint'}
- If the name is ???, do not reveal the identity. Describe only traits supported by the visible signal and current setting.
- Determine gender from explicit roleplay facts, established identity, pronouns, title, or observable presentation. Never infer gender from the spelling of a name alone. If there is no sound basis, write "장면에서 확인되지 않음".
- Determine age in this order: an explicit age or birth date in the supplied continuity; a stated school year or life stage combined with the current map time; established setting chronology for a clearly identified recurring character; then an observable age band. Never infer age from a name alone.
- For a clearly identified established character, use well-established setting chronology even when the character card does not repeat their age. Compare the established birth period or life stage with the supplied map year/time and return the narrowest plausible numerical age or age band rather than collapsing every adult to "성인".
- When chronology is the basis, ageBasis must state the concrete years, school year, career stage, or other checkable calculation used. Do not write only "established chronology" or the person's name. Do not use "중년" or "노년" when a numerical range can be calculated.
- In a school setting, prefer a supported school year with a compatible age range, such as "5학년(15~16세)". A student or stated school year must never be described as middle-aged or elderly.
- If the evidence supports only a range, give the narrowest defensible range. If none of the supplied facts supports even a range, write "정확한 나이는 확인되지 않음" rather than inventing one.
- ageBasis is required and briefly names the fact used for age: explicit RP statement, school year, map date, established chronology, role/title, or visible clue. Do not cite the person's name by itself as evidence.
- characterInfo should explain who this person is and their visible role in the scene in 3 to 5 sentences.
- currentMood, currentLocation, and currentActivity must reflect recent roleplay when possible.
- currentActivity should be character-specific and scene-friendly: use believable visible habits, props, duties, quirks, or canon-flavored actions when they fit the scene. Do not reduce everyone to bland distant observation.
- relationshipWithUser should describe the current relationship, distance, tension, or possible connection with {{user}} in 3 to 5 sentences. Do not invent impossible direct contact or unsupported intimacy.
- lastEncounterWithUser must follow confirmed recent roleplay. A shared school, house, workplace, village, routine, or social circle does not by itself prove a direct meeting; when none is shown, state that no direct encounter is confirmed.
- currentActivity should be 5 to 8 sentences with concrete visible details: where they stand, what they hold, who they avoid or seek, and where they may move next.
- currentTask should name at least one thing they are trying to do, find, hide, or avoid.
- thoughts should be 4 to 6 sentences, inferred from observable behavior and current context. Do not become omniscient.
- pocketContents should include 3 to 6 items from pockets, bag, hand, coat, or nearby belongings. Give each item a short reason or hint.
- hooks should include 2 to 4 short clues that make the user want to follow this signal.
- injectionText must be English roleplay context that can be used in the next response.

[Current location]
${wireJson(location || {}, 2)}

[Current world and time]
- Region: ${map?.regionName || '(not supplied)'}
- Map time: ${map?.timeHint || '(not supplied)'}
- Area state: ${map?.worldSummary || '(not supplied)'}

[Current map memory]
${summarizeMapMemory(memory)}

[Character card summary]
${getCharacterSummary() || '(unavailable)'}

[Persona]
${getPersonaSummary() || '(unavailable)'}

[Recent chat]
${getChatSnapshot() || '(no recent chat)'}

Return JSON only.`;
}



const PERSON_SEARCH_SCHEMA = {
    name: 'RoleplayPersonSearchModel',
    description: 'A localized person search result grounded in the supplied roleplay.',
    strict: true,
    value: {
        '$schema': 'http://json-schema.org/draft-04/schema#',
        type: 'object',
        properties: {
            name: { type: 'string' },
            isOnMap: { type: 'boolean' },
            gender: { type: 'string' },
            age: { type: 'string' },
            ageBasis: { type: 'string' },
            characterInfo: { type: 'string' },
            currentMood: { type: 'string' },
            currentLocation: { type: 'string' },
            currentActivity: { type: 'string' },
            relationshipWithUser: { type: 'string' },
            lastEncounterWithUser: { type: 'string' },
            currentTask: { type: 'string' },
            thoughts: { type: 'string' },
            pocketContents: { type: 'array', items: { type: 'string' } },
            confidence: { type: 'string' },
            summary: { type: 'string' },
            reason: { type: 'string' },
            trackerReaction: { type: 'string' },
            hooks: { type: 'array', items: { type: 'string' } },
            injectionText: { type: 'string' },
        },
        required: ['name', 'isOnMap', 'gender', 'age', 'ageBasis', 'characterInfo', 'currentMood', 'currentLocation', 'currentActivity', 'relationshipWithUser', 'lastEncounterWithUser', 'currentTask', 'thoughts', 'pocketContents', 'confidence', 'summary', 'reason', 'trackerReaction', 'hooks', 'injectionText'],
    },
};

const AGE_EVIDENCE_SCHEMA = {
    name: 'RoleplayPersonAgeEvidenceModel',
    description: 'A compact age estimate with a checkable chronology basis.',
    strict: true,
    value: {
        '$schema': 'http://json-schema.org/draft-04/schema#',
        type: 'object',
        properties: {
            age: { type: 'string' },
            ageBasis: { type: 'string' },
        },
        required: ['age', 'ageBasis'],
    },
};

const TRACK_REFRESH_SCHEMA = {
    name: 'RoleplayTrackingRefreshModel',
    description: 'A localized refreshed tracked person location/status card.',
    strict: true,
    value: {
        '$schema': 'http://json-schema.org/draft-04/schema#',
        type: 'object',
        properties: {
            name: { type: 'string' },
            currentLocation: { type: 'string' },
            movementSummary: { type: 'string' },
            currentActivity: { type: 'string' },
            trackerReaction: { type: 'string' },
            confidence: { type: 'string' },
            status: { type: 'string' },
            hooks: { type: 'array', items: { type: 'string' } },
            injectionText: { type: 'string' },
        },
        required: ['name', 'currentLocation', 'movementSummary', 'currentActivity', 'trackerReaction', 'confidence', 'status', 'hooks', 'injectionText'],
    },
};

const RECOMMENDATION_SCHEMA = {
    name: 'RoleplayPlaceRecommendationModel',
    description: 'A localized list of place recommendations grounded in the supplied roleplay.',
    strict: true,
    value: {
        '$schema': 'http://json-schema.org/draft-04/schema#',
        type: 'object',
        properties: {
            category: { type: 'string' },
            items: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string' },
                        title: { type: 'string' },
                        emoji: { type: 'string' },
                        locationName: { type: 'string' },
                        shortReview: { type: 'string' },
                        whyFits: { type: 'string' },
                        sceneHook: { type: 'string' },
                        details: { type: 'string' },
                        famousFor: { type: 'string' },
                        signature: { type: 'string' },
                        miniReviews: { type: 'array', items: { type: 'string' } },
                        possibleScenes: { type: 'array', items: { type: 'string' } },
                        injectionText: { type: 'string' },
                    },
                    required: ['id', 'title', 'emoji', 'locationName', 'shortReview', 'whyFits', 'sceneHook', 'details', 'famousFor', 'signature', 'miniReviews', 'possibleScenes', 'injectionText'],
                },
            },
        },
        required: ['category', 'items'],
    },
};

function buildPersonSearchPrompt(query, knownMapResult = null) {
    const memory = ensureMemory();
    const map = memory.map;
    const knownMapRule = knownMapResult
        ? `The current map confirms this person at ${knownMapResult.currentLocation}. Return isOnMap as true and keep currentLocation at that confirmed place while expanding the person's concrete present state.`
        : 'The current map was checked before this request. Return isOnMap as false; this request is locating a person who does not already have a matching map signal.';
    return `
Use the supplied roleplay continuity to locate the person the user searched for and return one complete, scene-ready person signal. The result must be useful on its own; it will be cached and reused if the user places it on the map.
Search query: ${query}

Rules:
- Write ordinary descriptive text in ${getMapNarrativeLanguage()}. Preserve recurring character and place names in the display form used by the current roleplay.
- Write injectionText only in English.
- ${knownMapRule}
- Use confirmed recent movement first. Otherwise infer the most plausible current location from the current time, established routine, role, obligations, unresolved events, last known place, and setting continuity. Do not move the person into the protagonists' current scene merely to make the result convenient.
- currentLocation must be a concrete place in the current world. confidence states how firm the location estimate is, and reason identifies the supplied facts that support it.
- summary and characterInfo together identify who this person is, why this location makes sense now, and what makes the signal worth opening. Do not merely say that a location was found.
- currentActivity is 4 to 6 concrete ${getMapNarrativeLanguage()} sentences. Show where the person is positioned, what they are holding or handling, the specific person/object/problem receiving their attention, what they are trying to accomplish, and the next movement that is already becoming likely.
- currentTask names the immediate thing they are trying to finish, find, deliver, prevent, hide, decide, or avoid.
- currentMood and thoughts are evidence-bounded inferences from observable behavior. Do not write omniscient secrets or a deep inner confession.
- relationshipWithUser and lastEncounterWithUser use only confirmed continuity. Shared membership in a school, workplace, family, village, or social group does not prove a direct encounter.
- pocketContents contains 2 to 5 scene-relevant things in a hand, pocket, bag, clothing, or immediate belongings. Each item carries a brief concrete use or clue, not decorative filler.
- hooks contains 2 to 4 specific followable signals tied to this person, place, object, task, or next movement. Avoid generic possibilities such as "they may talk to someone" or unrelated background events.
- Determine gender from explicit roleplay facts, established identity, pronouns, title, or observable presentation. Never infer gender from the spelling of a name alone. If there is no sound basis, write "장면에서 확인되지 않음".
- Determine age in this order: an explicit age or birth date in the supplied continuity; a stated school year or life stage combined with the current map time; established setting chronology for a clearly identified recurring character; then an observable age band. Never infer age from a name alone.
- For a clearly identified established character, use well-established setting chronology even when the character card does not repeat their age. Compare the established birth period or life stage with the supplied map year/time and return the narrowest plausible numerical age or age band rather than collapsing every adult to "성인".
- When chronology is the basis, ageBasis must state the concrete years, school year, career stage, or other checkable calculation used. Do not write only "established chronology" or the person's name. Do not use "중년" or "노년" when a numerical range can be calculated.
- In a school setting, prefer a supported school year with a compatible age range, such as "5학년(15~16세)". A student or stated school year must never be described as middle-aged or elderly.
- If the evidence supports only a range, give the narrowest defensible range. If none of the supplied facts supports even a range, write "정확한 나이는 확인되지 않음" rather than inventing one.
- ageBasis briefly names the exact basis used for age. A person's name by itself is never age evidence.
- trackerReaction records only an already observable reaction to the signal or surveillance. If no reaction is established, write "아직 추적 반응 없음" without inventing one.
- injectionText preserves the location, visible activity, immediate task, relevant people/objects, and followable signals as English roleplay context.

[Current world and time]
- Region: ${map?.regionName || '(not supplied)'}
- Map time: ${map?.timeHint || '(not supplied)'}
- Area state: ${map?.worldSummary || '(not supplied)'}

[Current map memory]
${summarizeMapMemory(memory)}

[Confirmed map signal for this search]
${knownMapResult ? wireJson({ name: knownMapResult.name, currentLocation: knownMapResult.currentLocation, currentActivity: knownMapResult.currentActivity, reason: knownMapResult.reason }, 2) : '(none; locate from continuity)'}

[Character card summary]
${getCharacterSummary() || '(unavailable)'}

[Persona]
${getPersonaSummary() || '(unavailable)'}

[Recent chat]
${getChatSnapshot(10) || '(no recent chat)'}

Return JSON only.`;
}

function ageBasisHasConcreteChronology(value) {
    const basis = String(value || '').replace(/\s+/g, ' ').trim();
    return /(?:^|[^0-9])(?:18|19|20)\d{2}(?:[^0-9]|$)|(?:^|[^0-9])(?:[1-9]\d?|1[01]\d|120)\s*(?:세|살)(?:[^0-9]|$)|(?:^|[^0-9])(?:[1-9]|1\d|20)\s*학년/.test(basis);
}

function ageEvidenceNeedsRepair(raw = {}) {
    const age = String(raw?.age || '').replace(/\s+/g, ' ').trim();
    const basis = String(raw?.ageBasis || '').replace(/\s+/g, ' ').trim();
    const unknown = !age || /(?:불명|미상|알 수 없음|알수없음|unknown|확인 불가|확인불가|정확한 나이는 확인되지 않음)/i.test(age);
    const chronologyClaim = /(?:확립|공식|원작|설정|연대기|출생|established|canon|chronolog|birth)/i.test(basis);
    return unknown || (chronologyClaim && !ageBasisHasConcreteChronology(basis));
}

function buildAgeEvidenceRepairPrompt(name, raw = {}) {
    const memory = ensureMemory();
    const map = memory.map;
    return `
Resolve the age evidence for this clearly identified roleplay person.
Target: ${name || raw?.name || '(unnamed target)'}
Previous age: ${raw?.age || '(not supplied)'}
Previous basis: ${raw?.ageBasis || '(not supplied)'}

Use the supplied roleplay facts first. If this is an established recurring character whose chronology is well established, use that established birth period or life stage even when the character card omits it, and calculate against the current world year or time. Return the narrowest defensible numerical age or range. ageBasis must show the checkable years, stated age, or school year used for the calculation. If no such evidence exists, return "정확한 나이는 확인되지 않음" and explain that no concrete basis is available.

[Current world and time]
- Region: ${map?.regionName || '(not supplied)'}
- Map time: ${map?.timeHint || '(not supplied)'}
- Area state: ${map?.worldSummary || '(not supplied)'}

[Character card]
${getCharacterSummary() || '(unavailable)'}

[Recent roleplay]
${getChatSnapshot(10) || '(no recent roleplay)'}

Return JSON only.`;
}

async function repairAgeEvidenceIfNeeded(raw, name = '', options = {}) {
    const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    if (!ageEvidenceNeedsRepair(obj)) return obj;
    try {
        const response = await generateQuietWithSelectedProfile(
            buildAgeEvidenceRepairPrompt(name || obj.name, obj),
            AGE_EVIDENCE_SCHEMA,
            { ...options, maxTokens: 700 },
        );
        const repaired = parseJson(response, 'person.age.repair');
        if (!repaired || !ageBasisHasConcreteChronology(repaired.ageBasis)) {
            pushDebugLog('person.age.repair.insufficient', '연령 재검증에서도 계산 가능한 근거를 확인하지 못했습니다.', {
                name: name || obj.name || '',
            });
            return obj;
        }
        return {
            ...obj,
            age: String(repaired.age || obj.age || ''),
            ageBasis: String(repaired.ageBasis || obj.ageBasis || ''),
        };
    } catch (error) {
        if (options.signal?.aborted || isMapGenerationCancelledError(error)) throw error;
        pushDebugLog('person.age.repair.error', '연령 근거 재검증 요청에 실패해 원래 결과를 사용합니다.', {
            name: name || obj.name || '',
            error: serializeForDebug(error),
        });
        return obj;
    }
}

function buildTrackRefreshPrompt(tracked) {
    const memory = ensureMemory();
    return `
Use the supplied roleplay continuity to refresh the tracked person's current location and activity.
Target: ${tracked.name}
Last known location: ${tracked.lastLocation || 'unknown'}
Last known status: ${tracked.lastActivity || tracked.summary || 'unknown'}

Rules:
- Write ordinary descriptive text in ${getMapNarrativeLanguage()}. Preserve recurring character and place names in the display form used by the current roleplay.
- Write injectionText only in English.
- If recent roleplay reveals the target's movement, follow it first.
- If no movement is shown, infer a plausible location from personality, time, current scene, and last known location; lower confidence when uncertain.
- If hiding, disappearing, or failed tracking fits the story, set status to a ${getMapNarrativeLanguage()} equivalent of "tracking unavailable" and explain why.
- trackerReaction should describe how the target reacts to being watched/tracked. Do not write a deep inner confession.

[Current map memory]
${summarizeMapMemory(memory)}

[Character card summary]
${getCharacterSummary() || '(unavailable)'}

[Recent chat]
${getChatSnapshot(10) || '(no recent chat)'}

Return JSON only.`;
}

function buildRecommendationPrompt(category) {
    const memory = ensureMemory();
    return `
Use the supplied roleplay continuity to recommend fitting places.
Search or recommendation request: ${category}

Rules:
- Write ordinary descriptive text in ${getMapNarrativeLanguage()}. Preserve recurring character and place names in the display form used by the current roleplay.
- Write injectionText only in English.
- category must be exactly the user's selected/input request.
- title must be only the place name. Do not put the category, theme, or the word "recommendation" in the title.
- locationName is mandatory and uses a compact, specific district, street, building, floor, wing, or nearby landmark cue that exists naturally in the supplied world.
- Recommendations fit the actual world, era, and physical space established by the roleplay.
- If the request is for food, restaurants, cafes, bars, pubs, desserts, or snacks, recommend only places where food or drinks can actually be ordered/eaten.
- If the request is for hot places, landmarks, or date spots, recommend famous places, scenic points, walking spots, shops, festivals, exhibits, or secret spots that people in this world would actually visit.
- Use existing map locations when they fit the category. If not, create new places that naturally exist in the current world. Do not force an unrelated map location to fit.
- Do not invent regular-customer history, dates, gifts, confessions, or private memories with a specific person unless recent chat explicitly supports it.
- Write results like ${getMapNarrativeLanguage()} place-search cards. shortReview should feel like "rating 4.x · one-line summary".
- miniReviews must be 2 plain ${getMapNarrativeLanguage()} strings with fake handles, for example "@ink_frog · 조용해서 공부하기 좋음". Do not return review objects, JSON strings, handle/review fields, or raw source data.
- details should be 5 to 7 sentences describing structure, seats, light, smell, sound, busy hours, visitors, and atmosphere.
- famousFor explains why the place is known.
- signature is a signature menu for food places, or the main viewpoint/attraction for landmarks.
- possibleScenes should include 2 to 3 natural scene hooks for the place. Do not invent unsupported dates or memories.

[Current map memory]
${summarizeMapMemory(memory)}

[Character card summary]
${getCharacterSummary() || '(unavailable)'}

[Recent chat]
${getChatSnapshot(10) || '(no recent chat)'}

Return JSON only.`;
}

function getSchoolYearAgeLabel(grade, contextText = '') {
    const year = Number(grade);
    if (!Number.isFinite(year) || year < 1 || year > 20) return '학생 연령대';
    const schoolLabel = `${year}학년`;
    if (year <= 7 && /(?:호그와트|마법학교|wizarding school|magic school)/i.test(String(contextText || ''))) {
        return `${schoolLabel}(${year + 10}~${year + 11}세)`;
    }
    return `${schoolLabel}(학생 연령대)`;
}

function normalizePersonAge(rawAge, ageBasis, options = {}) {
    const raw = String(rawAge || '').replace(/\s+/g, ' ').trim();
    const basis = String(ageBasis || '').replace(/\s+/g, ' ').trim();
    const identity = String(options.name || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const mapContext = String(options.contextText || '').replace(/\s+/g, ' ').trim();
    const subjectText = String(options.subjectText || '').replace(/\s+/g, ' ').trim();
    const proofText = `${raw} ${basis}`.trim();
    const evidenceText = `${proofText} ${subjectText}`.trim();
    const gradeMatch = evidenceText.match(/(?:^|[^0-9])([1-9]|1\d|20)\s*학년/);
    const studentEvidence = Boolean(gradeMatch) || /(?:재학생|학생\s*신분|학생으로\s*재학|학생\s*나이|학생\s*연령대)/.test(evidenceText);
    const elderlyClaim = /(?:노년|노인|고령|elderly|(?:6|7|8|9)0\s*대|(?:[6-9]\d|1\d{2})\s*(?:세|살))/i.test(raw);
    const adultAgeClaim = /(?:중년|장년|성인|middle[ -]?aged|adult|40\s*대|50\s*대|(?:4|5)0\s*(?:세|살))/i.test(raw);
    const explicitAgeMatch = evidenceText.match(/(?:^|[^0-9])([1-9]\d?|1[01]\d|120)\s*(?:세|살)(?:[^0-9]|$)/);
    const explicitAge = explicitAgeMatch ? Number(explicitAgeMatch[1]) : null;
    const mapYearMatch = mapContext.match(/(?:^|[^0-9])((?:18|19|20)\d{2})\s*년?/);
    const birthYearMatch = evidenceText.match(/((?:18|19|20)\d{2})\s*년(?:생|에\s*태어)/);
    const calculatedAge = mapYearMatch && birthYearMatch
        ? Number(mapYearMatch[1]) - Number(birthYearMatch[1])
        : null;
    const decadeMatch = raw.match(/([1-9])0\s*대/);
    const claimedDecade = decadeMatch ? Number(decadeMatch[1]) * 10 : null;
    const schoolAgeContext = /(?:호그와트|마법학교|초등|중학교|고등학교|미성년|청소년|wizarding school|magic school|secondary school|high school)/i.test(`${mapContext} ${basis} ${subjectText}`);
    const youngStudentEvidence = studentEvidence && schoolAgeContext && (!gradeMatch || Number(gradeMatch[1]) <= 7);
    const nameOnlyBasis = Boolean(identity) && (
        basis.toLowerCase() === identity
        || (/(?:이름|name)/i.test(basis) && !/(?:학년|출생|태어|나이|연령|연대|외견|주름|백발|직함|역할)/.test(basis))
    );
    const supportsOlderAge = (
        (Number.isFinite(explicitAge) && explicitAge >= 60)
        || (Number.isFinite(calculatedAge) && calculatedAge >= 60)
        || /(?:(?:6|7|8|9)0\s*대|(?:[6-9]\d|1\d{2})\s*(?:세|살)|노인으로\s*명시|고령으로\s*명시|깊은\s*주름|백발)/i.test(`${basis} ${subjectText}`)
    );
    const unsupportedChronologyClaim = /(?:확립|공식|원작|설정|연대기|출생|established|canon|chronolog|birth)/i.test(basis)
        && !ageBasisHasConcreteChronology(basis);

    if (youngStudentEvidence && (adultAgeClaim || elderlyClaim)) {
        return gradeMatch
            ? getSchoolYearAgeLabel(gradeMatch[1], mapContext)
            : '학생 연령대(정확한 나이는 확인되지 않음)';
    }
    if (studentEvidence && elderlyClaim) {
        return gradeMatch
            ? getSchoolYearAgeLabel(gradeMatch[1], mapContext)
            : '학생 연령대(정확한 나이는 확인되지 않음)';
    }
    if (elderlyClaim && Number.isFinite(explicitAge) && explicitAge < 60) {
        return `${explicitAge}세`;
    }
    if (elderlyClaim && Number.isFinite(calculatedAge) && calculatedAge > 0 && calculatedAge < 60) {
        return `${Math.max(0, calculatedAge - 1)}~${calculatedAge}세`;
    }
    if (Number.isFinite(calculatedAge) && calculatedAge > 0 && calculatedAge < 121
        && Number.isFinite(claimedDecade)
        && (calculatedAge < claimedDecade || calculatedAge >= claimedDecade + 10)) {
        return `${Math.max(0, calculatedAge - 1)}~${calculatedAge}세`;
    }
    if (elderlyClaim && !supportsOlderAge) {
        return Number.isFinite(calculatedAge) && calculatedAge > 0
            ? `${Math.max(0, calculatedAge - 1)}~${calculatedAge}세`
            : '정확한 나이는 확인되지 않음';
    }
    if (unsupportedChronologyClaim) return '정확한 나이는 확인되지 않음';
    if (!raw || /(불명|미상|알 수 없음|알수없음|unknown|n\/a|확인 불가|확인불가)/i.test(raw) || nameOnlyBasis) {
        if (gradeMatch) return getSchoolYearAgeLabel(gradeMatch[1], mapContext);
        if (Number.isFinite(calculatedAge) && calculatedAge > 0 && calculatedAge < 121) {
            return `${Math.max(0, calculatedAge - 1)}~${calculatedAge}세`;
        }
        return '정확한 나이는 확인되지 않음';
    }
    return raw;
}

function normalizeSearchResult(raw, query, extra = {}) {
    const obj = raw && typeof raw === 'object' ? raw : {};
    const pick = (key, fallback = '') => extra[key] ?? obj[key] ?? fallback;
    const memory = ensureMemory();
    const map = memory.map;
    const name = String(pick('name', query));
    const ageBasis = String(pick('ageBasis', '별도 연령 근거가 확인되지 않음'));
    const ageContext = [
        map?.regionName,
        map?.timeHint,
        map?.worldSummary,
        pick('currentLocation'),
        pick('characterInfo'),
    ].filter(Boolean).join(' ');
    return {
        id: pick('id', `search:${safeId(query)}:${Date.now()}`),
        type: 'person-search',
        query,
        name,
        isOnMap: Boolean(pick('isOnMap', false)),
        footstepId: String(pick('footstepId', '')),
        locationId: String(pick('locationId', '')),
        gender: String(pick('gender', '장면에서 확인되지 않음')),
        age: normalizePersonAge(pick('age'), ageBasis, { name, contextText: ageContext, subjectText: pick('characterInfo') }),
        ageBasis,
        characterInfo: String(pick('characterInfo', pick('summary', `${name}에 대한 현재 신호를 확인하고 있다.`))),
        currentMood: String(pick('currentMood', '표정과 행동에서 뚜렷한 기분을 확인하기 어려움')),
        currentLocation: String(pick('currentLocation', '위치 신호 흐림')),
        currentActivity: String(pick('currentActivity', '현재 행동이 또렷하지 않음')),
        relationshipWithUser: String(pick('relationshipWithUser', '직접 확인된 관계 정보 없음')),
        lastEncounterWithUser: String(pick('lastEncounterWithUser', '최근 직접 마주친 기록은 확인되지 않음')),
        currentTask: String(pick('currentTask', '당장 하려는 일은 아직 또렷하지 않음')),
        thoughts: String(pick('thoughts', '관찰 가능한 행동만으로는 속내를 단정할 수 없음')),
        pocketContents: normalizeStringArray(pick('pocketContents', []), [], 6),
        confidence: String(pick('confidence', '중간')),
        summary: String(pick('summary', pick('characterInfo', '검색 결과가 아직 충분히 또렷하지 않다.'))),
        reason: String(pick('reason', '')),
        trackerReaction: String(pick('trackerReaction', '아직 추적 반응 없음')),
        hooks: normalizeStringArray(pick('hooks', []), [], 5),
        injectionText: String(pick('injectionText', '')),
        mapGeneratedAt: String(pick('mapGeneratedAt', getMapLinkStamp(memory))),
        createdAt: String(pick('createdAt', nowStamp())),
    };
}

function getMapLinkStamp(memory = ensureMemory(), mapOverride = null) {
    const map = mapOverride || memory?.map;
    if (!map) return '';
    if ((!mapOverride || mapOverride === memory?.map) && memory?.mapRevision) {
        return String(memory.mapRevision);
    }
    const source = JSON.stringify({
        regionName: map.regionName || '',
        timeHint: map.timeHint || '',
        currentLocationId: map.currentLocationId || '',
        locations: (map.locations || []).map(location => [
            location.id || '',
            location.name || '',
            location.situation || '',
            location.details || '',
        ]),
        footsteps: (map.footsteps || []).map(footstep => [
            footstep.id || '',
            footstep.label || '',
            footstep.locationId || '',
            footstep.status || '',
        ]),
    });
    let hash = 2166136261;
    for (let index = 0; index < source.length; index++) {
        hash ^= source.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return `${String(memory.generatedAt || 'undated')}|${(hash >>> 0).toString(36)}`;
}

function findPersonInMap(query) {
    const memory = ensureMemory();
    const map = memory.map;
    const needle = String(query || '').trim().toLowerCase();
    if (!needle || !map) return null;
    const footstep = (map.footsteps || []).find(fp => isRenderableMapFootstep(fp)
        && String(fp.label || '').toLowerCase().includes(needle));
    if (footstep) {
        const loc = map.locations.find(l => l.id === footstep.locationId);
        const savedProfile = memory.footstepProfiles?.[footstep.id] || null;
        const cached = savedProfile && isFootstepProfileCurrent(savedProfile, footstep, map) ? savedProfile : null;
        return normalizeSearchResult({}, query, {
            isOnMap: true,
            footstepId: footstep.id,
            locationId: footstep.locationId,
            name: cached?.name || (footstep.visibleName ? footstep.label : '???'),
            gender: cached?.gender,
            age: cached?.age,
            ageBasis: cached?.ageBasis,
            characterInfo: cached?.characterInfo || `${footstep.visibleName ? footstep.label : '이 인물'}의 위치 신호가 ${loc?.name || '현재 지도'}에서 직접 확인된다.`,
            currentMood: cached?.currentMood,
            currentLocation: cached?.currentLocation || loc?.name || '알 수 없는 위치',
            currentActivity: cached?.currentActivity || footstep.status || '지도 위에 위치 신호가 보임',
            relationshipWithUser: cached?.relationshipWithUser,
            lastEncounterWithUser: cached?.lastEncounterWithUser,
            currentTask: cached?.currentTask,
            thoughts: cached?.thoughts,
            pocketContents: cached?.pocketContents || [],
            confidence: '높음',
            summary: cached?.characterInfo || `${footstep.visibleName ? footstep.label : '???'}의 위치와 움직임이 현재 지도 위에서 직접 확인된다.`,
            reason: '현재 지도 발자국/위치 신호에서 직접 확인됨.',
            trackerReaction: cached?.trackerReaction || '아직 추적 반응 없음',
            hooks: cached?.hooks || loc?.clues || [],
            injectionText: cached?.injectionText || '',
        });
    }
    for (const loc of map.locations || []) {
        const person = (loc.present || []).find(p => isIndividualSignalLabel(p)
            && !/^\?\?\?$/.test(String(p || '').trim())
            && String(p || '').toLowerCase().includes(needle));
        if (person) {
            return normalizeSearchResult({}, query, {
                isOnMap: true,
                locationId: loc.id,
                name: person,
                currentLocation: loc.name,
                characterInfo: `${person}은(는) ${loc.name}에 실제로 있는 인물로 확인된다. ${stripLong(loc.situation || '', 280)}`,
                currentActivity: stripLong(loc.details || loc.situation || `${loc.name}의 현장에 머물고 있다.`, 420),
                confidence: '중간',
                summary: `${person}은(는) 별도 발자국은 없지만 ${loc.name}의 현장 인물 목록에서 확인된다.`,
                reason: '현재 지도 장소 카드의 present 목록에서 확인됨.',
                currentTask: (loc.clues || [])[0] || `${loc.name}에서 진행 중인 상황에 관여하고 있다.`,
                hooks: loc.clues || [],
            });
        }
    }
    return null;
}

async function openPersonSearch() {
    renderRecommendationPanel('person');
}

async function handlePersonSearch(query) {
    if (!String(query || '').trim()) return;
    const memory = ensureMemory();
    const job = beginAuxiliaryJob('person-search', memory);
    if (!job) return;
    try {
    if (!memory.map) await generateMap(false);
    assertAuxiliaryJob(job);
    if (!memory.map) return;
    const startMap = memory.map;
    const startRevision = memory.mapRevision;
    const startChatSignature = rememberCurrentChatSignature?.() || getStableChatSignature();
    let found = findPersonInMap(query);
    if (found) {
        if (found.footstepId) {
            const footstep = memory.map?.footsteps?.find(item => item.id === found.footstepId);
            const savedProfile = footstep ? memory.footstepProfiles?.[footstep.id] : null;
            if (footstep && (!savedProfile || !isFootstepProfileCurrent(savedProfile, footstep, memory.map))) {
                const profile = await getOrGenerateFootstepProfile(footstep.id);
                if (!profile) return;
                assertAuxiliaryJob(job);
                assertChatSignatureUnchanged(startChatSignature, 'search.person');
                assertMapStateUnchanged(startMap, startRevision, 'search.person');
                assertMapSnapshotUnchanged(startMap, 'search.person', {
                    id: footstep.id,
                    locationId: footstep.locationId,
                    status: footstep.status,
                });
                if (profile) {
                    found = normalizeSearchResult(found, query, {
                        ...profile,
                        isOnMap: true,
                        footstepId: footstep.id,
                        locationId: footstep.locationId,
                        confidence: '높음',
                        summary: profile.characterInfo,
                        reason: '현재 지도 발자국/위치 신호와 상세 상태에서 확인됨.',
                    });
                }
            }
        } else if (found.locationId) {
            const confirmed = found;
            let enriched = false;
            await withLoader(mapUiFormat('checkSignal', query), async () => {
                const modeConfig = getOutputModeConfig();
                const rawText = await generateQuietWithSelectedProfile(buildPersonSearchPrompt(query, confirmed), PERSON_SEARCH_SCHEMA, auxiliaryRequestOptions(job, modeConfig.personSearchMaxTokens));
                assertAuxiliaryJob(job);
                assertChatSignatureUnchanged(startChatSignature, 'search.person');
                assertMapStateUnchanged(startMap, startRevision, 'search.person');
                assertMapSnapshotUnchanged(startMap, 'search.person');
                const parsed = parseJson(rawText, 'search.person.map_present');
                if (!parsed) throw new Error('지도 인물 검색 응답을 JSON 형식으로 읽지 못했습니다.');
                const ageChecked = await repairAgeEvidenceIfNeeded(parsed, parsed.name || query, auxiliaryRequestOptions(job, 700));
                assertAuxiliaryJob(job);
                assertChatSignatureUnchanged(startChatSignature, 'search.person');
                assertMapStateUnchanged(startMap, startRevision, 'search.person');
                assertMapSnapshotUnchanged(startMap, 'search.person');
                found = normalizeSearchResult(ageChecked, query, {
                    isOnMap: true,
                    footstepId: '',
                    locationId: confirmed.locationId,
                    currentLocation: confirmed.currentLocation,
                    confidence: '높음',
                    reason: [confirmed.reason, parsed.reason].filter(Boolean).join(' '),
                });
                enriched = true;
            });
            if (!enriched) return;
        }
        assertAuxiliaryJob(job);
        assertMapStateUnchanged(startMap, startRevision, 'search.person');
        memory.searchResults = [found, ...(memory.searchResults || [])];
        const saved = await saveMemory(memory);
        pushDebugLog(saved ? 'search.person.store.success' : 'search.person.store.save_failed', saved
            ? '지도에서 찾은 인물 검색 기록을 저장했습니다.'
            : '인물 검색 기록 저장을 확인하지 못했습니다.', {
            personSearchHistory: memory.searchResults?.length || 0,
            saved,
        });
        if (saved && canShowAuxiliaryResult(job) && memory.map === startMap && memory.mapRevision === startRevision) renderPersonSearchResultPanel(found, 'search');
        return;
    }

    let result = null;
    await withLoader(mapUiFormat('findSignal', query), async () => {
        let rawText = '';
        const modeConfig = getOutputModeConfig();
        rawText = await generateQuietWithSelectedProfile(buildPersonSearchPrompt(query), PERSON_SEARCH_SCHEMA, auxiliaryRequestOptions(job, modeConfig.personSearchMaxTokens));
        assertAuxiliaryJob(job);
                assertChatSignatureUnchanged(startChatSignature, 'search.person');
                assertMapStateUnchanged(startMap, startRevision, 'search.person');
        assertMapSnapshotUnchanged(startMap, 'search.person');
        const parsed = parseJson(rawText, 'search.person');
        if (!parsed) throw new Error('인물 검색 응답을 JSON 형식으로 읽지 못했습니다.');
        const ageChecked = await repairAgeEvidenceIfNeeded(parsed, parsed.name || query, auxiliaryRequestOptions(job, 700));
        assertAuxiliaryJob(job);
                assertChatSignatureUnchanged(startChatSignature, 'search.person');
                assertMapStateUnchanged(startMap, startRevision, 'search.person');
        assertMapSnapshotUnchanged(startMap, 'search.person');
        result = normalizeSearchResult(ageChecked, query, { isOnMap: false });
        memory.searchResults = [result, ...(memory.searchResults || [])];
        const saved = await saveMemory(memory);
        if (!saved) result = null;
        assertAuxiliaryJob(job);
        pushDebugLog(saved ? 'search.person.store.success' : 'search.person.store.save_failed', saved
            ? '인물 검색 기록을 저장했습니다.'
            : '인물 검색 기록 저장을 확인하지 못했습니다.', {
            personSearchHistory: memory.searchResults?.length || 0,
            saved,
        });
    });
    if (result && canShowAuxiliaryResult(job) && memory.map === startMap && memory.mapRevision === startRevision) renderPersonSearchResultPanel(result, 'search');
    } catch (error) {
        if (isMapGenerationCancelledError(error)) return;
        toast('인물 검색을 완료하지 못했습니다.', 'error');
        pushDebugLog('search.person.error', String(error?.message || error));
    } finally {
        finishAuxiliaryJob(job);
    }
}

function getLivePersonSearchLinks(result, memory = ensureMemory()) {
    const map = memory?.map;
    if (!map || !result) return { locationId: '', footstepId: '' };
    const resultMapGeneratedAt = String(result.mapGeneratedAt || '');
    const currentMapGeneratedAt = getMapLinkStamp(memory);
    if (!resultMapGeneratedAt || !currentMapGeneratedAt || resultMapGeneratedAt !== currentMapGeneratedAt) {
        return { locationId: '', footstepId: '' };
    }
    const locationId = (map.locations || []).some(location => location.id === result.locationId)
        ? String(result.locationId)
        : '';
    const footstep = (map.footsteps || []).find(item => item.id === result.footstepId);
    const expectedName = normalizeDiscoveryText(simplifyFootstepLabel(result.name));
    const liveName = normalizeDiscoveryText(footstep?.label);
    const samePerson = !expectedName || !liveName || expectedName === liveName || expectedName.includes(liveName) || liveName.includes(expectedName);
    const footstepId = footstep && samePerson && (!locationId || footstep.locationId === locationId)
        ? String(footstep.id)
        : '';
    return { locationId, footstepId };
}

function renderPersonSearchResultPanel(result, origin = 'search') {
    if (!isMapOverlayVisible()) return;
    const panel = document.getElementById('mma-side-panel');
    if (!panel || !result) return;
    const backTitle = origin === 'notebook' ? '수첩으로 돌아가기' : '인물 찾기로 돌아가기';
    const liveLinks = getLivePersonSearchLinks(result);
    panel.innerHTML = `
        <div class="mma-action-panel mma-person-search-result-panel">
            <header class="mma-place-header">
                <div><span class="mma-place-icon">${mapControlIcon('magnifying-glass')}</span><strong>인물 검색</strong></div>
                <button aria-label="${escapeHtml(backTitle)}" title="${escapeHtml(backTitle)}" data-action="back">${mapControlIcon('reply', '↩')}</button>
            </header>
            <article class="mma-event-card person-search-card">
                <div class="mma-event-title"><b>${escapeHtml(result.name)}</b><span>${result.isOnMap ? '지도 확인' : '추정'}</span></div>
                <div class="mma-person-signal-meta"><small class="mma-person-signal-status">${result.isOnMap ? '지도에서 확인' : '위치 추정'}</small><small>신뢰도 ${escapeHtml(result.confidence || '중간')}</small>${result.age ? `<small>${escapeHtml(result.age)}</small>` : ''}</div>
                <div class="mma-event-location">${isModernTheme() ? '●' : '📍'} ${escapeHtml(result.currentLocation)}</div>
                <p class="mma-person-signal-summary">${escapeHtml(result.characterInfo || result.summary)}</p>
                <section class="mma-person-signal-block">
                    <h4>인물 정보</h4>
                    <ul>
                        <li><b>성별:</b> ${escapeHtml(result.gender || '장면에서 확인되지 않음')}</li>
                        <li><b>나이:</b> ${escapeHtml(result.age || '정확한 나이는 확인되지 않음')}</li>
                        ${result.ageBasis ? `<li><b>나이 판단 근거:</b> ${escapeHtml(result.ageBasis)}</li>` : ''}
                        <li><b>현재 기분:</b> ${escapeHtml(result.currentMood || '뚜렷하게 확인되지 않음')}</li>
                    </ul>
                </section>
                <section class="mma-person-signal-block">
                    <h4>현재 신호</h4>
                    <p>${escapeHtml(result.currentActivity)}</p>
                    ${result.currentTask ? `<p><b>당장 하려는 일:</b> ${escapeHtml(result.currentTask)}</p>` : ''}
                </section>
                ${result.relationshipWithUser ? `<section class="mma-person-signal-block"><h4>유저와의 관계</h4><p>${escapeHtml(result.relationshipWithUser)}</p></section>` : ''}
                ${result.lastEncounterWithUser ? `<section class="mma-person-signal-block"><h4>가장 최근 마주친 순간</h4><p>${escapeHtml(result.lastEncounterWithUser)}</p></section>` : ''}
                ${result.thoughts ? `<section class="mma-person-signal-block"><h4>현재 생각</h4><p>${escapeHtml(result.thoughts)}</p></section>` : ''}
                ${result.pocketContents?.length ? `<section class="mma-person-signal-block"><h4>소지품</h4><ul>${result.pocketContents.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul></section>` : ''}
                ${result.reason ? `<section class="mma-person-signal-block"><h4>판단 근거</h4><p>${escapeHtml(result.reason)}</p></section>` : ''}
                ${result.hooks?.length ? `<section class="mma-person-signal-block"><h4>따라갈 만한 단서</h4><ul>${result.hooks.map(h => `<li>${escapeHtml(h)}</li>`).join('')}</ul></section>` : ''}
                <div class="mma-event-actions">
                    ${liveLinks.locationId ? '<button data-action="show-location">위치 보기</button>' : ''}
                    ${liveLinks.footstepId ? '<button data-action="open-footstep">상세 보기</button>' : '<button data-action="add-footstep">지도에 표시</button>'}
                    <button data-action="track-person" title="이 인물의 이후 위치 변화를 수첩에서 다시 확인합니다.">${mapControlIcon('eye')} 이후 동선 추적</button>
                    <button data-action="open-search-history">${mapControlIcon('book', '▤')} 기록 보기</button>
                </div>
                <small class="mma-search-auto-save-note">검색 결과는 수첩에 자동 저장됩니다.</small>
            </article>
        </div>
    `;
    panel.querySelector('[data-action="back"]')?.addEventListener('click', () => {
        if (origin === 'notebook') renderNotebookPanel();
        else renderRecommendationPanel('person');
    });
    panel.querySelector('[data-action="show-location"]')?.addEventListener('click', () => selectLocation(liveLinks.locationId));
    panel.querySelector('[data-action="open-footstep"]')?.addEventListener('click', () => handleFootstepClick(liveLinks.footstepId));
    panel.querySelector('[data-action="add-footstep"]')?.addEventListener('click', () => addSearchResultToMap(result));
    panel.querySelector('[data-action="track-person"]')?.addEventListener('click', () => trackPersonFromResult(result));
    panel.querySelector('[data-action="open-search-history"]')?.addEventListener('click', () => renderNotebookPanel());
}

async function addSearchResultToMap(result) {
    if (activeMapGeneration) { toast('이미 지도 정보를 읽는 중입니다.', 'info'); return; }
    const memory = ensureMemory();
    const map = memory.map;
    if (!map || !result) return;
    if (!isIndividualSignalLabel(result.name)) {
        toast('지도에는 한 명의 인물로 확인되는 검색 결과만 표시할 수 있습니다.', 'info');
        return;
    }
    const resultMapGeneratedAt = String(result.mapGeneratedAt || '');
    const currentMapGeneratedAt = getMapLinkStamp(memory);
    const belongsToCurrentMap = Boolean(resultMapGeneratedAt && currentMapGeneratedAt && resultMapGeneratedAt === currentMapGeneratedAt);
    let locationId = belongsToCurrentMap && (map.locations || []).some(location => location.id === result.locationId)
        ? result.locationId
        : '';
    if (!locationId) {
        const searchedLocation = String(result.currentLocation || '').replace(/\s+/g, ' ').trim();
        if (isPlaceholderLocationName(searchedLocation)) {
            toast('검색 결과에 지도에 표시할 구체적인 장소가 없습니다.', 'info');
            return;
        }
        const byName = findUnambiguousLocationNameMatch(map.locations || [], searchedLocation);
        if (byName) {
            locationId = byName.id;
        } else if ((map.locations || []).length < 12) {
            const location = {
                id: `search-loc-${safeId(searchedLocation, 'place')}-${Date.now()}`,
                name: searchedLocation,
                icon: '📍',
                situation: String(result.currentActivity || result.summary || `${result.name}의 현재 위치 신호가 이곳에서 확인된다.`).trim(),
                details: [result.characterInfo, result.currentTask ? `현재 하려는 일: ${result.currentTask}` : '', result.reason ? `위치 판단 근거: ${result.reason}` : ''].filter(Boolean).join(' '),
                present: uniqueStrings([result.name], 1),
                clues: uniqueStrings(result.hooks || [], 4),
                eventIds: [],
                injectionText: '',
                source: 'person-search',
                createdAt: nowStamp(),
            };
            map.locations.push(location);
            locationId = location.id;
        } else {
            toast(mapUiFormat('locationLimit', searchedLocation), 'info');
            return;
        }
    }
    if (!locationId) return;
    const footstepLabel = simplifyFootstepLabel(result.name);
    const existingFootstep = (map.footsteps || []).find(item => item.locationId === locationId
        && String(item.label || '').toLowerCase() === String(footstepLabel || '').toLowerCase());
    const fp = existingFootstep || {
        id: `search-foot-${safeId(result.name)}-${Date.now()}`,
        label: footstepLabel,
        locationId,
        status: result.currentActivity || result.summary || '검색으로 추가된 위치 신호',
        visibleName: !/^\?\?\?$/.test(String(result.name || '')),
    };
    fp.status = result.currentActivity || result.summary || fp.status || '검색으로 추가된 위치 신호';
    map.footsteps = uniqueFootsteps([fp, ...(map.footsteps || []).filter(item => item.id !== fp.id)]);
    result.footstepId = fp.id;
    result.locationId = locationId;
    const cachedProfile = normalizeFootstepProfile({
        name: result.name,
        gender: result.gender,
        age: result.age,
        ageBasis: result.ageBasis,
        characterInfo: result.characterInfo || result.summary,
        currentMood: result.currentMood,
        currentLocation: result.currentLocation,
        currentActivity: result.currentActivity,
        relationshipWithUser: result.relationshipWithUser,
        lastEncounterWithUser: result.lastEncounterWithUser,
        currentTask: result.currentTask,
        thoughts: result.thoughts,
        pocketContents: result.pocketContents,
        hooks: result.hooks,
        injectionText: result.injectionText,
    }, fp);
    memory.footstepProfiles = { ...(memory.footstepProfiles || {}), [fp.id]: cachedProfile };
    result.mapGeneratedAt = getMapLinkStamp(memory);
    const saved = await saveMemory(memory);
    if (!saved) {
        toast('위치 신호를 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'warning');
        return;
    }
    if (isMapOverlayVisible() && getExistingMemory() === memory) refreshMapCanvasMarkers(memory);
    if (getExistingMemory() === memory) selectLocation(locationId, memory);
    toast(isBonbonTheme()
        ? mapUiFormat('piecePlaced', result.name)
        : mapUiFormat('signalShown', result.name), 'success');
}

function uniqueFootsteps(list) {
    const seen = new Set();
    const out = [];
    for (const fp of list || []) {
        if (!isIndividualSignalLabel(fp?.label)) continue;
        const key = `${String(fp.label || '').toLowerCase()}|${fp.locationId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(fp);
    }
    return out;
}

async function trackFootstep(footstepId) {
    const memory = ensureMemory();
    const map = memory.map;
    const footstep = map?.footsteps?.find(fp => fp.id === footstepId);
    if (!footstep) return;
    const profile = memory.footstepProfiles?.[footstepId];
    const loc = map.locations.find(l => l.id === footstep.locationId);
    const tracked = {
        id: `track:${safeId(profile?.name || footstep.label)}:${Date.now()}`,
        name: profile?.name || footstep.label || '???',
        sourceFootstepId: footstepId,
        lastLocation: profile?.currentLocation || loc?.name || '알 수 없는 위치',
        lastActivity: profile?.currentActivity || footstep.status || '위치 신호 확인됨',
        summary: profile?.characterInfo || '',
        trackerReaction: '아직 추적 반응을 확인하지 않음',
        confidence: '높음',
        signalStatus: '지도에서 확인',
        hooks: profile?.hooks || [],
        injectionText: profile?.injectionText || '',
        createdAt: nowStamp(),
        updatedAt: nowStamp(),
        history: [],
    };
    upsertTrackedPerson(tracked);
    if (!await saveMemory(memory) || getExistingMemory() !== memory || !lifecycleEnabled) return;
    toast(isBonbonTheme()
        ? mapUiFormat('routeCardSaved', tracked.name)
        : mapUiFormat('trackFuture', tracked.name), 'success');
    renderNotebookPanel();
}

async function trackPersonFromResult(result) {
    if (!result) return;
    const memory = ensureMemory();
    const tracked = {
        id: `track:${safeId(result.name)}:${Date.now()}`,
        name: result.name,
        sourceFootstepId: result.footstepId || '',
        lastLocation: result.currentLocation || '위치 신호 흐림',
        lastActivity: result.currentActivity || result.summary || '검색 결과에서 추적 시작',
        summary: result.summary || '',
        trackerReaction: result.trackerReaction || '',
        confidence: result.confidence || '중간',
        signalStatus: result.isOnMap ? '지도에서 확인' : '위치 추정',
        hooks: result.hooks || [],
        injectionText: result.injectionText || '',
        createdAt: nowStamp(),
        updatedAt: nowStamp(),
        history: [],
    };
    upsertTrackedPerson(tracked);
    if (!await saveMemory(memory) || getExistingMemory() !== memory || !lifecycleEnabled) return;
    toast(isBonbonTheme()
        ? mapUiFormat('routeCardSaved', tracked.name)
        : mapUiFormat('trackFuture', tracked.name), 'success');
    renderNotebookPanel();
}

function upsertTrackedPerson(tracked) {
    const memory = ensureMemory();
    const identity = value => stableOwnerKey('person', String(value || '').normalize('NFC').trim().replace(/\s+/g,' ').toLowerCase());
    const canonicalKey = identity(tracked.name);
    const matching = Object.keys(memory.trackedPeople).filter(key => identity(memory.trackedPeople[key]?.name) === canonicalKey);
    // Keep a matching legacy key (and its history/route references), but
    // never merge different names merely because their old lossy keys collide.
    const key = matching.includes(canonicalKey) ? canonicalKey : (matching[0] || canonicalKey);
    const previous = memory.trackedPeople[key] || {};
    memory.trackedPeople[key] = {
        ...previous,
        ...tracked,
        id: previous.id || tracked.id,
        createdAt: previous.createdAt || tracked.createdAt || nowStamp(),
        updatedAt: nowStamp(),
        history: Array.isArray(previous.history) ? previous.history : [],
    };
}

async function refreshTrackedPerson(key) {
    const memory = ensureMemory();
    const tracked = memory.trackedPeople?.[key];
    if (!tracked) return;
    const job = beginAuxiliaryJob('track', memory, key);
    if (!job) return;
    let saved = false;
    try {
    await withLoader(mapUiFormat('refreshTracked', tracked.name), async () => {
        let rawText = '';
        rawText = await generateQuietWithSelectedProfile(buildTrackRefreshPrompt(tracked), TRACK_REFRESH_SCHEMA, auxiliaryRequestOptions(job, 5000));
        assertAuxiliaryJob(job);
        if (memory.trackedPeople?.[key] !== tracked) throw createMapGenerationCancelledError('tracked person changed');
        const parsed = parseJson(rawText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('인물 상태 응답을 JSON 형식으로 읽지 못했습니다.');
        tracked.history = Array.isArray(tracked.history) ? tracked.history : [];
        tracked.history.unshift({
            location: tracked.lastLocation,
            activity: tracked.lastActivity,
            reaction: tracked.trackerReaction,
            confidence: tracked.confidence || '',
            at: tracked.updatedAt || nowStamp(),
        });
        tracked.lastLocation = String(parsed.currentLocation || tracked.lastLocation || '위치 신호 흐림');
        tracked.lastActivity = String(parsed.currentActivity || parsed.movementSummary || tracked.lastActivity || '현재 행동 불명');
        tracked.summary = String(parsed.movementSummary || tracked.summary || '');
        tracked.trackerReaction = String(parsed.trackerReaction || tracked.trackerReaction || '추적 반응 흐림');
        tracked.confidence = String(parsed.confidence || '중간');
        tracked.status = String(parsed.status || '추적 중');
        tracked.hooks = normalizeStringArray(parsed.hooks || tracked.hooks || [], [], 6);
        tracked.injectionText = String(parsed.injectionText || tracked.injectionText || '');
        tracked.updatedAt = nowStamp();
        saved = await saveMemory(memory);
        assertAuxiliaryJob(job);
    });
    if (!saved || !canShowAuxiliaryResult(job)) return;
    if (visibleTrackedRouteKey === key) refreshTrackedRoute(memory);
    renderNotebookPanel();
    } finally { finishAuxiliaryJob(job); }
}

async function removeTrackedPerson(key) {
    const memory = ensureMemory();
    delete memory.trackedPeople[key];
    if (!await saveMemory(memory)) return;
    if (getExistingMemory() !== memory) return;
    if (visibleTrackedRouteKey === key) clearTrackedRoute();
    renderNotebookPanel();
}


function renderFailurePanel(title = '지도 생성 실패', detail = '처리 중 오류가 발생했습니다.') {
    if (!isMapOverlayVisible()) return;
    const content = document.getElementById('mma-content');
    if (!content) return;
    pushDebugLog('render.failure', detail);
    const theme = getThemeConfig();
    content.innerHTML = `
        <section class="mma-spell-screen mma-failure-screen">
            <div class="mma-spell-top">
                <div class="mma-brand">${escapeHtml(theme.shortLabel)}</div>
                <div class="mma-spell-actions">
                    <button class="mma-managed-button mma-close-button" data-action="close" aria-label="${isBonbonTheme() ? '게임 상자 닫기' : '닫기'}" title="${isBonbonTheme() ? '게임 상자 닫기' : '닫기'}">${escapeHtml(theme.closeText)}</button>
                </div>
            </div>
            <div class="mma-parchment-center">
                <div class="mma-blank-note">${escapeHtml(localizeMapUiText(title))}</div>
                <p class="mma-spell-hint">${escapeHtml(localizeMapUiText(detail))}</p>
                <div class="mma-place-actions">
                    <button data-action="copy-debug">${mapControlIcon('bug')} 디버그 로그 복사</button>
                    <button data-action="retry-map">다시 시도</button>
                </div>
            </div>
        </section>
    `;
    content.querySelector('[data-action="close"]')?.addEventListener('click', () => closeMap('failure-close'));
    content.querySelector('[data-action="copy-debug"]')?.addEventListener('click', () => copyDebugLogsToClipboard());
    content.querySelector('[data-action="retry-map"]')?.addEventListener('click', () => generateMap(true));
}

function renderRecommendationPanel(activeTab = 'place') {
    if (!isMapOverlayVisible()) return;
    const panel = document.getElementById('mma-side-panel');
    if (!panel) return;
    syncQuestViewButton(false);
    const selectedTab = activeTab === 'person' ? 'person' : 'place';
    const categories = isKoreanMapLocale()
        ? ['맛집', '데이트 명소', '요즘 핫플레이스', '산책 코스']
        : ['Restaurants', 'Date spots', 'Trending places', 'Walking routes'];
    const categoryLabels = ['맛집', '데이트 명소', '요즘 핫플레이스', '산책 코스'];
    const personPanel = `
        <p class="mma-panel-note">현재 지도에 표시된 인물을 먼저 확인합니다. 지도에 없으면 현재 RP를 바탕으로 위치를 별도로 찾습니다.</p>
        <div class="mma-custom-search mma-person-search-form">
            <input id="mma-person-search-query" class="text_pole" placeholder="찾을 인물 이름" autocomplete="off">
            <button type="button" data-action="person-search">찾기</button>
        </div>
    `;
    const placePanel = `
        <p class="mma-panel-note">어떤 장소를 검색해볼까요? 모든 검색 내역은 수첩에 기록할 수 있습니다.</p>
        <div class="mma-recommend-buttons">
            ${categories.map((cat, index) => `<button data-category="${escapeHtml(cat)}">${escapeHtml(localizeMapUiText(categoryLabels[index]))}</button>`).join('')}
        </div>
        <div class="mma-custom-search">
            <input id="mma-custom-recommend" class="text_pole" placeholder="예) 비 오는 날 데이트, 비밀 명소, 고백하기 좋은 곳">
            <button data-action="custom-recommend">검색</button>
        </div>
        <div id="mma-recommend-results">${renderRecommendationCards(ensureMemory().recommendations || [])}</div>
    `;
    panel.innerHTML = `
        <div class="mma-action-panel mma-search-panel">
            <header class="mma-place-header">
                <div><span class="mma-place-icon">${mapControlIcon('magnifying-glass')}</span><strong>검색</strong></div>
                <button aria-label="위치 카드로 돌아가기" title="위치 카드로 돌아가기" data-action="back">${mapControlIcon('reply', '↩')}</button>
            </header>
            <div class="mma-search-tabs" role="tablist" aria-label="검색 종류">
                <button type="button" role="tab" data-search-tab="person" aria-selected="${selectedTab === 'person'}" class="${selectedTab === 'person' ? 'active' : ''}">${mapControlIcon('user')} 인물 찾기</button>
                <button type="button" role="tab" data-search-tab="place" aria-selected="${selectedTab === 'place'}" class="${selectedTab === 'place' ? 'active' : ''}">${mapControlIcon('location-dot')} 장소 찾기</button>
            </div>
            ${selectedTab === 'person' ? personPanel : placePanel}
        </div>
    `;
    panel.querySelector('[data-action="back"]')?.addEventListener('click', () => renderLocationPanel(ensureMemory().selectedLocationId));
    panel.querySelectorAll('[data-search-tab]').forEach(button => button.addEventListener('click', () => renderRecommendationPanel(button.dataset.searchTab)));
    const submitPersonSearch = () => {
        const value = panel.querySelector('#mma-person-search-query')?.value?.trim();
        if (value) handlePersonSearch(value);
    };
    panel.querySelector('[data-action="person-search"]')?.addEventListener('click', submitPersonSearch);
    panel.querySelector('#mma-person-search-query')?.addEventListener('keydown', event => {
        if (event.key === 'Enter') submitPersonSearch();
    });
    panel.querySelectorAll('[data-category]').forEach(button => button.addEventListener('click', () => generateRecommendations(button.dataset.category)));
    panel.querySelector('[data-action="custom-recommend"]')?.addEventListener('click', () => {
        const value = panel.querySelector('#mma-custom-recommend')?.value?.trim();
        if (value) generateRecommendations(value);
    });
    wireRecommendationButtons(panel);
}


function parseMaybeJsonValue(value) {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (!trimmed || !/^[\[{]/.test(trimmed)) return value;
    try {
        return JSON.parse(trimmed);
    } catch {
        return value;
    }
}

function formatMiniReviewValue(value) {
    const parsed = parseMaybeJsonValue(value);
    if (Array.isArray(parsed)) {
        return parsed.map(formatMiniReviewValue).filter(Boolean).join(' / ');
    }
    if (parsed && typeof parsed === 'object') {
        const handle = String(parsed.handle || parsed.user || parsed.name || parsed.nickname || '').trim();
        const review = String(parsed.review || parsed.text || parsed.comment || parsed.body || parsed.content || '').trim();
        if (handle && review) return `${handle} · ${review}`;
        if (review) return review;
        if (handle) return handle;
        return '';
    }
    return String(parsed || '').trim();
}

function normalizeMiniReviewArray(value, max = 2) {
    const source = Array.isArray(value) ? value : (value ? [value] : []);
    const out = [];
    const add = (entry) => {
        const parsed = parseMaybeJsonValue(entry);
        if (Array.isArray(parsed)) {
            parsed.forEach(add);
            return;
        }
        const formatted = formatMiniReviewValue(parsed).replace(/\s+/g, ' ').trim();
        if (formatted) out.push(formatted);
    };
    source.forEach(add);
    return uniqueStrings(out, max);
}

function getRecommendationLocationLabel(item = {}) {
    const explicit = String(item.locationName || '').replace(/\s+/g, ' ').trim();
    if (explicit && !/^(?:알 수 없는 위치|unknown location|unknown|위치 미상)$/i.test(explicit)) return explicit;

    const title = String(item.title || '').trim();
    const mapRegion = String(ensureMemory()?.map?.regionName || '').trim();
    const source = `${title} ${mapRegion}`.toLowerCase();
    if (/honeydukes|허니듀크|호니듀크|호그스미드|hogsmeade/.test(source)) return '호그스미드 · 하이 스트리트';
    if (/다이애건|diagon/.test(source)) return '다이애건 앨리 · 상점가';
    if (/호그와트|hogwarts|그리핀도르|슬리데린|후플푸프|래번클로|기숙사|연회장|도서관/.test(source)) {
        const local = mapRegion && /호그와트|hogwarts/i.test(mapRegion) ? mapRegion.replace(/^호그와트\s*[··-]?\s*/i, '').trim() : '';
        return `호그와트 · ${local || '교내 구역'}`;
    }
    if (mapRegion) return `${mapRegion} · ${title || '주변'}`;
    return title ? `${title} 인근` : '현재 장면 인근';
}

function renderRecommendationCards(items) {
    const list = items || [];
    if (!list.length) return '<p class="mma-empty">아직 검색한 장소가 없습니다.</p>';
    return list.map(item => `
        <article class="mma-event-card recommendation-card" data-recommend-id="${escapeHtml(item.id)}">
            <div class="mma-event-title"><b>${escapeHtml(item.emoji || '⭐')} ${escapeHtml(item.title)}</b></div>
            <div class="mma-event-location">📍 ${escapeHtml(getRecommendationLocationLabel(item))}</div>
            <p class="mma-rating-line">${escapeHtml(item.shortReview || '')}</p>
            ${normalizeMiniReviewArray(item.miniReviews, 2).length ? `<ul class="mma-mini-reviews mma-review-list">${normalizeMiniReviewArray(item.miniReviews, 2).map(review => `<li>${escapeHtml(review)}</li>`).join('')}</ul>` : ''}
            ${item.details ? `<p class="mma-space-description">${escapeHtml(item.details)}</p>` : ''}
            <p class="mma-event-detail"><b>유명한 이유</b>: ${escapeHtml(item.famousFor || item.whyFits || '')}</p>
            <p class="mma-event-detail"><b>시그니처</b>: ${escapeHtml(item.signature || '아직 뚜렷하지 않음')}</p>
            <p class="mma-event-detail"><b>예상 시나리오</b>: ${escapeHtml(item.sceneHook || '')}</p>
            ${Array.isArray(item.possibleScenes) && item.possibleScenes.length ? `<ul class="mma-possible-scenes">${item.possibleScenes.slice(0, 3).map(scene => `<li>${escapeHtml(scene)}</li>`).join('')}</ul>` : ''}
            <div class="mma-event-actions">
                ${renderActionButtons('recommendation', item.id)}
                <button class="mma-recommend-delete" title="검색 결과를 완전히 삭제" aria-label="검색 결과 삭제" data-recommend-delete="${escapeHtml(item.id)}">${mapControlIcon('trash', '×')}</button>
            </div>
        </article>
    `).join('');
}

function isInteractiveRecommendationTarget(target) {
    return Boolean(target?.closest?.('button, input, select, textarea, a, summary, details'));
}

async function deleteRecommendation(id) {
    const memory = ensureMemory();
    const item = (memory.recommendations || []).find(x => x.id === id);
    if (!item) {
        pushDebugLog('search.place.delete.missing', '삭제 대상 검색 장소를 찾지 못했습니다.', {
            placeResults: memory.recommendations?.length || 0,
        });
        toast('이미 삭제되었거나 찾을 수 없는 검색 결과입니다.', 'warning');
        return false;
    }
    if (!await askMapConfirmation(mapUiFormat('deletePlace', item.title || localizeMapUiText('이 검색 장소')))) return false;
    if (getExistingMemory() !== memory) return false;

    const before = {
        placeResults: memory.recommendations?.length || 0,
        managedItems: memory.managedItems?.length || 0,
        activeContexts: getActiveInjectionItems().length,
    };
    pushDebugLog('search.place.delete.start', '검색 장소 삭제를 시작했습니다.', before);

    const linkedManagedItems = (memory.managedItems || []).filter(x => x.sourceId === `recommendation:${id}` || x.id === `recommendation:${id}`);
    const removedInjectedContext = linkedManagedItems.some(x => ['injected', 'char_notice', 'user_notice'].includes(x.status));

    memory.recommendations = (memory.recommendations || []).filter(x => x.id !== id);
    memory.managedItems = (memory.managedItems || []).filter(x => x.sourceId !== `recommendation:${id}` && x.id !== `recommendation:${id}`);

    const saved = await saveMemory(memory);
    const { notebook } = getCharacterNotebook(getSettings(), memory.sharedNotebookKey || getCurrentCharacterKey());
    const removedFromChat = !(memory.recommendations || []).some(x => x.id === id);
    const removedFromNotebook = !(notebook?.recommendations || []).some(x => x.id === id);
    const removedManaged = !(memory.managedItems || []).some(x => x.sourceId === `recommendation:${id}` || x.id === `recommendation:${id}`);
    const verified = Boolean(saved && removedFromChat && removedFromNotebook && removedManaged);

    pushDebugLog(verified ? 'search.place.delete.success' : 'search.place.delete.verify_failed', verified
        ? '검색 장소 삭제 저장을 확인했습니다.'
        : '검색 장소 삭제 저장 확인에 실패했습니다.', {
        before,
        after: {
            placeResults: memory.recommendations?.length || 0,
            managedItems: memory.managedItems?.length || 0,
            activeContexts: getActiveInjectionItems().length,
        },
        saved,
        removedFromChat,
        removedFromNotebook,
        removedManaged,
        removedInjectedContext,
    });

    // A plain search-result delete does not touch roleplay context at all.
    // Rebuild the hidden extension prompt only when this same item had been
    // explicitly set to inject / character notice / user notice.
    if (verified && removedInjectedContext) syncExtensionPrompt();
    if (!lifecycleEnabled || getExistingMemory() !== memory) return verified;
    toast(verified ? '검색 내역을 완전히 삭제했습니다.' : '삭제 저장을 확인하지 못했습니다. 디버그 로그를 확인해 주세요.', verified ? 'success' : 'warning');
    const panel = document.getElementById('mma-side-panel');
    if (panel?.querySelector('#mma-recommend-results')) renderRecommendationPanel();
    else renderNotebookPanel();
    return verified;
}

function wireRecommendationButtons(root) {
    root.querySelectorAll('[data-recommend-delete]').forEach(button => {
        button.addEventListener('click', () => deleteRecommendation(button.dataset.recommendDelete));
    });
    root.querySelectorAll('[data-event-action]').forEach(button => {
        button.addEventListener('click', () => handleManageAction(button.dataset.type, button.dataset.id, button.dataset.eventAction));
    });
    root.querySelectorAll('[data-recommend-collect]').forEach(button => {
        button.addEventListener('click', async () => {
            const memory = ensureMemory();
            const item = memory.recommendations.find(x => x.id === button.dataset.recommendCollect);
            if (item) item.collected = true;
            const saved = await saveMemory(memory);
            pushDebugLog('search.place.collect', '검색 장소를 수첩에 수집했습니다.', {
                placeResults: memory.recommendations?.length || 0,
                collectedPlaces: (memory.recommendations || []).filter(entry => entry?.collected).length,
                saved,
            });
            toast(saved ? '검색 내역을 수첩에 기록했습니다.' : '수첩 저장을 확인하지 못했습니다. 디버그 로그를 확인해 주세요.', saved ? 'success' : 'warning');
            if (lifecycleEnabled && getExistingMemory() === memory) renderNotebookPanel();
        });
    });
    root.querySelectorAll('[data-recommend-id]').forEach(card => {
        let pressTimer = null;
        const clearPress = () => {
            if (pressTimer) clearTimeout(pressTimer);
            pressTimer = null;
        };
        card.addEventListener('contextmenu', event => {
            if (isInteractiveRecommendationTarget(event.target)) return;
            event.preventDefault();
            deleteRecommendation(card.dataset.recommendId);
        });
        card.addEventListener('pointerdown', event => {
            if (isInteractiveRecommendationTarget(event.target)) return;
            clearPress();
            pressTimer = setTimeout(() => {
                pressTimer = null;
                deleteRecommendation(card.dataset.recommendId);
            }, 760);
        });
        ['pointerup', 'pointerleave', 'pointercancel', 'dragstart'].forEach(type => card.addEventListener(type, clearPress));
    });
}

async function generateRecommendations(category) {
    if (!String(category || '').trim()) return;
    const memory = ensureMemory();
    const job = beginAuxiliaryJob('place-search', memory);
    if (!job) return;
    const map = memory.map;
    const revision = memory.mapRevision;
    let saved = false;
    try {
    pushDebugLog('search.place.generate.start', '장소 검색을 시작했습니다.', {
        placeResults: memory.recommendations?.length || 0,
    });
    const categorySource = ({ Restaurants: '맛집', 'Date spots': '데이트 명소', 'Trending places': '요즘 핫플레이스', 'Walking routes': '산책 코스' })[category];
    const categoryLabel = categorySource ? localizeMapUiText(categorySource) : category;
    await withLoader(mapUiFormat('recommendLoading', categoryLabel), async () => {
        let rawText = '';
        rawText = await generateQuietWithSelectedProfile(buildRecommendationPrompt(category), RECOMMENDATION_SCHEMA, auxiliaryRequestOptions(job, 5000));
        assertAuxiliaryJob(job);
        assertMapStateUnchanged(map, revision, 'search.place');
        const parsed = parseJson(rawText);
        if (!Array.isArray(parsed?.items)) throw new Error('장소 검색 응답을 JSON 형식으로 읽지 못했습니다.');
        const items = parsed.items.filter(item => item && typeof item === 'object' && !Array.isArray(item)).map((item, index) => ({
            id: item.id ? `recommendation:${safeId(item.id)}:${Date.now()}-${index}` : `recommendation:${safeId(item.title || category)}:${Date.now()}-${index}`,
            category: category,
            title: String(item.title || `검색 장소 ${index + 1}`),
            emoji: String(item.emoji || '⭐'),
            locationName: getRecommendationLocationLabel(item),
            shortReview: String(item.shortReview || ''),
            whyFits: String(item.whyFits || ''),
            sceneHook: String(item.sceneHook || ''),
            details: String(item.details || ''),
            famousFor: String(item.famousFor || item.famousReason || ''),
            signature: String(item.signature || item.famousMenu || item.representativeMenu || item.signatureMenu || ''),
            miniReviews: normalizeMiniReviewArray(item.miniReviews || item.reviews || [], 2),
            possibleScenes: normalizeStringArray(item.possibleScenes || item.sceneHooks || [], [], 4),
            injectionText: String(item.injectionText || ''),
            collected: false,
            createdAt: nowStamp(),
        }));
        const existing = memory.recommendations || [];
        const collected = existing.filter(entry => entry?.collected);
        const transient = [...items, ...existing.filter(entry => !entry?.collected)]
            .slice(0, UNCOLLECTED_RECOMMENDATION_LIMIT);
        memory.recommendations = [...transient, ...collected];
        saved = await saveMemory(memory);
        assertAuxiliaryJob(job);
        pushDebugLog(saved ? 'search.place.generate.success' : 'search.place.generate.save_failed', saved
            ? '장소 검색 결과를 저장했습니다.'
            : '장소 검색 결과 저장을 확인하지 못했습니다.', {
            added: items.length,
            placeResults: memory.recommendations?.length || 0,
            saved,
        });
    });
    if (saved && canShowAuxiliaryResult(job) && memory.map === map && memory.mapRevision === revision) renderRecommendationPanel();
    } finally { finishAuxiliaryJob(job); }
}

function renderNotebookPanel() {
    if (!isMapOverlayVisible()) return;
    const panel = document.getElementById('mma-side-panel');
    if (!panel) return;
    syncQuestViewButton(false);
    const memory = ensureMemory();
    const managed = getManagedPanelItems(memory);
    const trackedEntries = Object.entries(memory.trackedPeople || {});
    const searchHistory = memory.searchResults || [];
    const recommendations = (memory.recommendations || []).filter(x => x.collected);
    panel.innerHTML = `
        <div class="mma-action-panel mma-notebook-panel">
            <header class="mma-place-header">
                <div><span class="mma-place-icon">${mapControlIcon('book')}</span><strong>수첩</strong></div>
                <button aria-label="위치 카드로 돌아가기" title="위치 카드로 돌아가기" data-action="back">${mapControlIcon('reply', '↩')}</button>
            </header>
            <p class="mma-panel-note">반영 데이터, 추적 중인 인물, 수집한 장소를 한곳에서 볼 수 있습니다. 반영 데이터만 롤플에 반영되고 그 외 정보는 수첩에서만 볼 수 있습니다. 수집한 정보, 추적 중인 인물을 반영 데이터로 변경할 수 있습니다.</p>
            <details open class="mma-notebook-section"><summary>반영/수집 데이터 <small>${managed.length}</small></summary>${managed.length ? managed.map(item => renderManagedItemCard(item)).join('') : '<p class="mma-empty">반영 또는 수집 중인 항목이 없습니다.</p>'}</details>
            <details class="mma-notebook-section" data-mma-notebook-section="tracked"><summary>추적 중인 인물 <small>${trackedEntries.length}</small></summary></details>
            <details class="mma-notebook-section" data-mma-notebook-section="history"><summary>인물 검색 기록 <small>${searchHistory.length}</small></summary></details>
            <details class="mma-notebook-section" data-mma-notebook-section="recommendations"><summary>수집한 검색 장소 <small>${recommendations.length}</small></summary></details>
        </div>
    `;
    panel.querySelector('[data-action="back"]')?.addEventListener('click', () => renderLocationPanel(memory.selectedLocationId));
    panel.querySelectorAll('[data-event-action]').forEach(button => {
        button.addEventListener('click', () => handleManageAction(button.dataset.type, button.dataset.id, button.dataset.eventAction));
    });
    const sections = {
        tracked: {
            render: () => trackedEntries.length ? trackedEntries.map(([key,item]) => renderTrackedCard(key,item)).join('') : '<p class="mma-empty">아직 추적 중인 인물이 없습니다.</p>',
            bind: root => {
                root.querySelectorAll('[data-track-refresh]').forEach(button => button.addEventListener('click', () => refreshTrackedPerson(button.dataset.trackRefresh)));
                root.querySelectorAll('[data-track-route]').forEach(button => button.addEventListener('click', () => showTrackedRoute(button.dataset.trackRoute)));
                root.querySelectorAll('[data-track-remove]').forEach(button => button.addEventListener('click', () => removeTrackedPerson(button.dataset.trackRemove)));
            },
        },
        history: {
            render: () => searchHistory.length ? searchHistory.map(renderSearchHistoryCard).join('') : '<p class="mma-empty">아직 인물 검색 기록이 없습니다.</p>',
            bind: root => {
                root.querySelectorAll('[data-search-open]').forEach(button => button.addEventListener('click', () => {
                    const result = ensureMemory().searchResults?.find(entry => entry.id === button.dataset.searchOpen);
                    if (result) renderPersonSearchResultPanel(result, 'notebook');
                }));
                root.querySelectorAll('[data-search-delete]').forEach(button => button.addEventListener('click', () => deletePersonSearchResult(button.dataset.searchDelete)));
            },
        },
        recommendations: {
            render: () => recommendations.length ? renderRecommendationCards(recommendations) : '<p class="mma-empty">수집한 검색 장소가 없습니다.</p>',
            bind: wireRecommendationButtons,
        },
    };
    for (const section of panel.querySelectorAll('[data-mma-notebook-section]')) {
        const surface = sections[section.dataset.mmaNotebookSection];
        const reveal = () => {
            if (!section.open || !section.isConnected || !isMapOverlayVisible()) return;
            section.removeEventListener('toggle', reveal);
            section.insertAdjacentHTML('beforeend', surface.render());
            surface.bind(section);
        };
        section.addEventListener('toggle', reveal);
    }
}


let visibleTrackedRouteKey = '';
const trackedRouteRenderKeys = new WeakMap();

function getTrackedRouteSegments(tracked, map, positions) {
    if (!tracked || !isValidMapData(map)) return [];
    const byName = new Map(map.locations.map((loc, i) => [String(loc.id), positions[i]]));
    const history = Array.isArray(tracked.history) ? tracked.history.slice(0, 12).reverse() : [];
    const points = [...history.map(h => ({ location: h.location, confidence: h.confidence || '' })),
        { location: tracked.lastLocation, confidence: tracked.confidence || '' }]
        .map(item => ({
            point: byName.get(String(findUnambiguousLocationNameMatch(map.locations, item.location)?.id || '')) || null,
            high: /^(?:높음|high|confirmed)$/i.test(String(item.confidence || '').trim()),
        }));
    const result = [];
    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i];
        if (!a.point || !b.point) continue;
        if (a.point.x === b.point.x && a.point.y === b.point.y) continue;
        result.push({ from: a.point, to: b.point, estimated: !(a.high && b.high) });
    }
    return result;
}

function drawTrackedRoute(canvas, map, positions, memoryArg = null) {
    const tracked = (memoryArg || ensureMemory()).trackedPeople?.[visibleTrackedRouteKey];
    const segments = tracked ? getTrackedRouteSegments(tracked, map, positions) : [];
    const key = JSON.stringify([visibleTrackedRouteKey, tracked?.name, getCurrentLocale(), segments]);
    if (trackedRouteRenderKeys.get(canvas) === key) return;
    canvas.querySelectorAll('.mma-tracked-route-layer, .mma-tracked-route-legend').forEach(node => node.remove());
    trackedRouteRenderKeys.set(canvas, key);
    if (!segments.length) return;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.classList.add('mma-tracked-route-layer');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    for (const segment of segments) {
        const line = document.createElementNS(ns, 'line');
        line.setAttribute('x1', String(segment.from.x));
        line.setAttribute('y1', String(segment.from.y));
        line.setAttribute('x2', String(segment.to.x));
        line.setAttribute('y2', String(segment.to.y));
        line.classList.add('mma-tracked-route-segment');
        if (segment.estimated) line.classList.add('mma-route-estimated');
        svg.appendChild(line);
    }
    const legend = document.createElement('div');
    legend.className = 'mma-tracked-route-legend';
    legend.textContent = mapUiFormat('routeLegend', tracked.name);
    const trigger = canvas.querySelector('.mma-map-discovery-trigger');
    if (trigger) trigger.after(svg, legend);
    else canvas.append(svg, legend);
}

function refreshTrackedRoute(memoryArg = null) {
    if (!isMapOverlayVisible()) return;
    const canvas = document.getElementById('mma-map-canvas');
    const toolbar = document.querySelector('#mma-window .mma-toolbar-actions');
    if (!canvas || !toolbar) return;
    const clear = toolbar.querySelector('[data-action="clear-route"]');
    if (!visibleTrackedRouteKey) {
        canvas.querySelectorAll('.mma-tracked-route-layer, .mma-tracked-route-legend').forEach(node => node.remove());
        trackedRouteRenderKeys.delete(canvas);
        clear?.remove();
        return;
    }
    const memory = memoryArg || ensureMemory();
    const map = memory.map;
    if (!isValidMapData(map)) return;
    const positions = mapMarkerPositions.get(canvas) || getNodePositions(map.locations.length);
    const previousLegend = canvas.querySelector('.mma-tracked-route-legend');
    drawTrackedRoute(canvas, map, positions, memory);
    if (!previousLegend && canvas.querySelector('.mma-tracked-route-legend')) queueMapMarkerLayout(canvas, true);
    if (!clear) {
        const button = document.createElement('button');
        button.dataset.action = 'clear-route';
        button.title = '지도에서 동선 숨기기';
        button.setAttribute('aria-label', button.title);
        button.innerHTML = mapControlIcon('eye-slash', '×');
        button.addEventListener('click', clearTrackedRoute);
        toolbar.insertBefore(button, toolbar.querySelector('[data-action="recommend"]'));
    }
}

function clearTrackedRoute() {
    visibleTrackedRouteKey = '';
    refreshTrackedRoute();
}

function showTrackedRoute(key) {
    const memory = ensureMemory();
    const map = memory.map;
    const tracked = memory.trackedPeople?.[key];
    if (!tracked || !isValidMapData(map)) return;
    if (visibleTrackedRouteKey === key) {
        clearTrackedRoute();
        return;
    }
    const pos = isBonbonTheme() ? getBonbonJourneyPositions(map.locations.length) : getNodePositions(map.locations.length);
    if (!getTrackedRouteSegments(tracked, map, pos).length) {
        toast(mapUiFormat('routeNeedsPoints'), 'info');
        return;
    }
    visibleTrackedRouteKey = key;
    refreshTrackedRoute(memory);
}

function renderTrackedCard(key, item) {
    const activityText = item.lastActivity || item.summary || '현재 행동이 또렷하지 않습니다.';
    const history = item.history?.length ? `<details class="mma-track-history"><summary>이전 동선</summary><ul>${item.history.map(h => `<li>${escapeHtml(h.at || '')} — ${escapeHtml(h.location || '')}: ${escapeHtml(h.activity || '')}</li>`).join('')}</ul></details>` : '';
    return `
        <article class="mma-event-card tracked-card">
            <div class="mma-event-title"><b>👁 ${escapeHtml(item.name)}</b><span>${escapeHtml(item.status || '추적 중')}</span></div>
            ${isModernTheme() ? `<div class="mma-person-signal-meta"><small class="mma-person-signal-status">${escapeHtml(item.status || '추적 중')}</small>${item.signalStatus ? `<small>${escapeHtml(item.signalStatus)}</small>` : ''}${item.confidence ? `<small>신뢰도 ${escapeHtml(item.confidence)}</small>` : ''}</div>` : ''}
            <div class="mma-event-location">${isModernTheme() ? '●' : '📍'} ${escapeHtml(item.lastLocation || '위치 신호 흐림')}</div>
            <div class="mma-scroll-text"><p>${escapeHtml(activityText)}</p></div>
            ${item.trackerReaction ? `<div class="mma-scroll-text small"><p><b>추적 반응</b>: ${escapeHtml(item.trackerReaction)}</p></div>` : ''}
            ${Array.isArray(item.hooks) && item.hooks.length ? `<ul class="mma-possible-scenes">${item.hooks.slice(0, 4).map(hook => `<li>${escapeHtml(hook)}</li>`).join('')}</ul>` : ''}
            <div class="mma-event-actions">
                <button data-track-refresh="${escapeHtml(key)}">지금 어디 있지?</button>
                <button data-track-route="${escapeHtml(key)}">${mapControlIcon('shoe-prints')} 동선 지도 보기</button>
                ${renderActionButtons('tracked', key)}
                <button data-track-remove="${escapeHtml(key)}">추적 해제</button>
            </div>
            ${history}
        </article>
    `;
}

function renderSearchHistoryCard(result) {
    return `
        <article class="mma-event-card search-history-card">
            <div class="mma-event-title"><b>🔎 ${escapeHtml(result.name || result.query)}</b><span>${escapeHtml(result.confidence || '검색')}</span></div>
            ${isModernTheme() ? `<div class="mma-person-signal-meta"><small class="mma-person-signal-status">${result.isOnMap ? '지도에서 확인' : '위치 추정'}</small><small>신뢰도 ${escapeHtml(result.confidence || '중간')}</small></div>` : ''}
            <div class="mma-event-location">${isModernTheme() ? '●' : '📍'} ${escapeHtml(result.currentLocation || '위치 신호 흐림')}</div>
            <p>${escapeHtml(stripLong(result.summary || result.currentActivity || '', 220))}</p>
            <div class="mma-event-actions">
                <button data-search-open="${escapeHtml(result.id)}">다시 보기</button>
                <button data-search-delete="${escapeHtml(result.id)}">${mapControlIcon('trash', '×')} 삭제</button>
            </div>
        </article>
    `;
}

async function deletePersonSearchResult(id) {
    const memory = ensureMemory();
    const exists = (memory.searchResults || []).some(result => result.id === id);
    if (!exists) {
        pushDebugLog('search.person.delete.missing', '삭제 대상 인물 검색 기록을 찾지 못했습니다.', {
            personSearchHistory: memory.searchResults?.length || 0,
        });
        toast('이미 삭제되었거나 찾을 수 없는 검색 기록입니다.', 'warning');
        return false;
    }
    if (!await askMapConfirmation(mapUiFormat('deletePerson'))) return false;
    if (getExistingMemory() !== memory) return false;

    const before = memory.searchResults?.length || 0;
    memory.searchResults = (memory.searchResults || []).filter(result => result.id !== id);
    const saved = await saveMemory(memory);
    const { notebook } = getCharacterNotebook(getSettings(), memory.sharedNotebookKey || getCurrentCharacterKey());
    const removedFromChat = !(memory.searchResults || []).some(result => result.id === id);
    const removedFromNotebook = !(notebook?.searchResults || []).some(result => result.id === id);
    const verified = Boolean(saved && removedFromChat && removedFromNotebook);
    pushDebugLog(verified ? 'search.person.delete.success' : 'search.person.delete.verify_failed', verified
        ? '인물 검색 기록 삭제와 수첩 동기화를 확인했습니다.'
        : '인물 검색 기록 삭제 후 수첩 동기화 확인에 실패했습니다.', {
        before,
        after: memory.searchResults?.length || 0,
        saved,
        removedFromChat,
        removedFromNotebook,
    });
    if (!lifecycleEnabled || getExistingMemory() !== memory) return verified;
    toast(verified ? '인물 검색 기록을 삭제했습니다.' : '삭제 저장을 확인하지 못했습니다. 디버그 로그를 확인해 주세요.', verified ? 'success' : 'warning');
    renderNotebookPanel();
    return verified;
}


async function getConnectionManagerRequestService() {
    try {
        const context = stContext ? stContext() : SillyTavern?.getContext?.();
        if (context?.ConnectionManagerRequestService?.sendRequest) return context.ConnectionManagerRequestService;
    } catch {
        // fall through
    }
    if (globalThis.ConnectionManagerRequestService?.sendRequest) return globalThis.ConnectionManagerRequestService;
    try {
        const mod = await import('/scripts/extensions/shared.js');
        return mod?.ConnectionManagerRequestService || null;
    } catch {
        return null;
    }
}

function getConnectionManagerProfilesRaw() {
    try {
        const ctx = stContext ? stContext() : SillyTavern?.getContext?.();
        const profiles = ctx?.extensionSettings?.connectionManager?.profiles;
        return Array.isArray(profiles) ? profiles : [];
    } catch {
        return [];
    }
}

function normalizeCmProfile(profile) {
    if (!profile || typeof profile !== 'object') return null;
    const id = String(profile.id || '').trim();
    const name = String(profile.name || '').trim();
    if (!id || !name) return null;
    return { ...profile, id, name };
}

function findCmProfile(value) {
    const wanted = String(value || '').trim();
    if (!wanted || wanted === 'main' || wanted === 'current') return null;
    return getConnectionManagerProfilesRaw().map(normalizeCmProfile).filter(Boolean).find(p => p.id === wanted || p.name === wanted) || null;
}

// The host already exposes its current profile list and synchronous filter.
function getSupportedConnectionProfilesForExtension() {
    try {
        const context = stContext();
        const raw = context?.extensionSettings?.connectionManager?.profiles;
        if (!Array.isArray(raw)) return [];
        const Service = context?.ConnectionManagerRequestService || globalThis.ConnectionManagerRequestService;
        const profiles = Service?.getSupportedProfiles ? Service.getSupportedProfiles() : raw;
        return Array.isArray(profiles) ? profiles.map(normalizeCmProfile).filter(Boolean) : [];
    } catch {
        return [];
    }
}

async function runSlash(command) {
    const ctx = stContext();
    const runner = globalThis.SillyTavern?.executeSlashCommandsWithOptions || ctx.executeSlashCommandsWithOptions;
    if (typeof runner !== 'function') return null;
    const result = await runner(command, { source: MODULE_NAME, handleExecutionErrors: false, handleParserErrors: false });
    return result?.pipe ?? result?.text ?? result;
}

function quoteSlashArg(value) {
    return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function getSavedConnectionProfiles() {
    return getSupportedConnectionProfilesForExtension();
}


async function getCurrentProfileName() {
    try {
        const raw = await runSlash('/profile');
        if (!raw) return '';
        return String(raw).replace(/^Current profile:\s*/i, '').trim();
    } catch {
        return '';
    }
}

function getJsonOnlyInstruction(jsonSchema) {
    if (!jsonSchema) return '';
    return '\n\nImportant: Return exactly one valid JSON object only. Do not add markdown fences, comments, explanations, or any text before or after the JSON.';
}

function getSchemaAwareJsonInstruction(jsonSchema) {
    if (!jsonSchema) return '';
    if (String(jsonSchema?.name || '').startsWith('RoleplayArea')) {
        const { situation, details } = jsonSchema.value.properties.locations.items.properties;
        const proseRule = `Each situation has ${situation.minItems} to ${situation.maxItems} connected passages; each details array has ${details.minItems} to ${details.maxItems} complementary passages.`;
        return `${getJsonOnlyInstruction(jsonSchema)}

Top-level keys: regionName, worldSummary, timeHint, currentLocationName, locations, footsteps, worldEvents, personalEvents.
Each location requires name, icon, situation, details, present, clues. Both situation and details are JSON arrays of prose strings, not objects with named sensory categories. ${proseRule} Each string may contain multiple sentences; adjacent strings should read as one natural paragraph when joined with spaces. Do not add paragraph labels, numbered sensory items, or extra schema keys.
Footsteps use label, locationName, status. Quests use title, locationName, summary, details, reward. Every quest field is one JSON string. Keep all summary sentences inside the summary string and all detail sentences inside the details string.

Check the proposed pins against the activated sources before emitting JSON. If you would describe the pin itself as across the boundary, unreachable on foot, or expressly off limits now, leave that name out of locations and show any observation from a distinct reachable place. An accessible exterior or viewpoint can be a pin of its own. Keep inventing reachable local scenes. New map proposals can introduce records, institutions, permissions and special rewards. Make them concrete and compatible with established roleplay. Give quests a named giver and a condition for earning the reward. Discovery, consent, resolution and receiving the reward remain to be roleplayed.`;
    }
    if (jsonSchema === LOCATION_SCHEMA) {
        return `${getJsonOnlyInstruction(jsonSchema)}

Never return only an empty object {}.
The JSON must include location, events, and footsteps for the refreshed location.`;
    }
    if (String(jsonSchema?.name || '') === 'RoleplayMapPersonRosterRepair') {
        const count = Number(jsonSchema?.value?.properties?.footsteps?.minItems || FOOTSTEP_TARGET_MIN);
        return `${getJsonOnlyInstruction(jsonSchema)}

Never return only an empty object {}.
The JSON must include footsteps with exactly ${count} additional named individual people. Every item includes label, locationName, and status. Labels must be proper names or proper names plus one short title; do not use ???, counts, activity phrases, generic roles, crowds, or groups.`;
    }
    if (String(jsonSchema?.name || '') === 'RoleplayMapLocationIconReview') {
        const count = Number(jsonSchema?.value?.properties?.icons?.minItems || 0);
        return `${getJsonOnlyInstruction(jsonSchema)}

Never return only an empty object {}.
The top-level key is "icons" and its value is an array of exactly ${count} objects. Shape: {"icons":[{"id":"<supplied target ID>","icon":"<one literal emoji>"}]}. Replace the placeholders with the actual ids and icons. Include each target id once. Do not use an object keyed by location IDs.`;
    }
    if (jsonSchema === FOOTSTEP_PROFILE_SCHEMA) {
        return `${getJsonOnlyInstruction(jsonSchema)}

Never return only an empty object {}.
The JSON must include name, gender, age, ageBasis, characterInfo, currentMood, currentLocation, currentActivity, relationshipWithUser, lastEncounterWithUser, currentTask, thoughts, pocketContents, hooks, and injectionText.`;
    }
    if (jsonSchema === PERSON_SEARCH_SCHEMA) {
        return `${getJsonOnlyInstruction(jsonSchema)}

Never return only an empty object {}.
The JSON must include name, isOnMap, gender, age, ageBasis, characterInfo, currentMood, currentLocation, currentActivity, relationshipWithUser, lastEncounterWithUser, currentTask, thoughts, pocketContents, confidence, summary, reason, trackerReaction, hooks, and injectionText.`;
    }
    if (jsonSchema === TRACK_REFRESH_SCHEMA) {
        return `${getJsonOnlyInstruction(jsonSchema)}

Never return only an empty object {}.
The JSON must include name, currentLocation, movementSummary, currentActivity, trackerReaction, confidence, status, hooks, and injectionText.`;
    }
    if (jsonSchema === RECOMMENDATION_SCHEMA) {
        return `${getJsonOnlyInstruction(jsonSchema)}

Never return only an empty object {}.
The JSON must include category and items. Put at least 3 recommendation items in items.`;
    }
    if (/^(?:MapDiscoveries|SurroundingScenes)/.test(String(jsonSchema?.name || ''))) {
        return `${getJsonOnlyInstruction(jsonSchema)}

Never return only an empty object {}.
The JSON must include items. Each item includes category, emoji, title, locationName, focus, focusContext, evidenceLevel, observation, stakes, interactions, participants, sourceAnchors, motifKey, and continuationOf.`;
    }
    return `${getJsonOnlyInstruction(jsonSchema)}

Never return only an empty object {}. Return the required fields for the requested schema.`;
}

function extractGeneratedText(raw) {
    if (raw == null) return '';
    if (typeof raw === 'string') return raw;
    if (typeof raw === 'object') {
        if (typeof raw.assistantText === 'string') return raw.assistantText;
        if (typeof raw.content === 'string') return raw.content;
        if (typeof raw.text === 'string') return raw.text;
        if (typeof raw.response === 'string') return raw.response;
        if (typeof raw.message?.content === 'string') return raw.message.content;
        if (typeof raw.choices?.[0]?.message?.content === 'string') return raw.choices[0].message.content;
        if (typeof raw.choices?.[0]?.text === 'string') return raw.choices[0].text;
        if (typeof raw.candidates?.[0]?.content?.parts?.[0]?.text === 'string') return raw.candidates[0].content.parts[0].text;
        return JSON.stringify(raw);
    }
    return String(raw);
}

function isEmptyObjectResponse(text) {
    const parsed = parseJson(text);
    return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length === 0;
}



function createMapGenerationCancelledError(reason = 'cancelled') {
    const error = new Error(`Map generation cancelled: ${reason}`);
    error.name = 'AbortError';
    error.mmaGenerationCancelled = true;
    return error;
}

function isMapGenerationCancelledError(error) {
    return Boolean(error?.mmaGenerationCancelled);
}

function isMapOverlayVisible() {
    const overlay = document.getElementById('mma-overlay');
    return Boolean(overlay && !overlay.classList.contains('mma-hidden'));
}

function isViewingLocationPanel(locationId = '') {
    const panel = document.getElementById('mma-side-panel');
    const card = panel?.querySelector('.mma-place-card[data-mma-location-id]');
    if (!card || !card.querySelector('[data-action="refresh-location"]')) return false;
    return !locationId || card.dataset.mmaLocationId === String(locationId);
}

function refreshVisibleMapAfterBackgroundUpdate({ locationId = '', forceMapView = false } = {}) {
    if (!isMapOverlayVisible()) return false;
    const canvas = document.getElementById('mma-map-canvas');
    const panel = document.getElementById('mma-side-panel');
    if (forceMapView || !canvas || !panel) {
        renderMapView();
        return true;
    }

    // Keep the panel the user is currently reading. Only refresh that panel
    // when it is still the exact place which just finished updating.
    const memory = ensureMemory();
    refreshMapCanvasMarkers(memory);
    refreshMapGenerationControls();
    if (locationId && isViewingLocationPanel(locationId)) {
        renderLocationPanel(locationId, memory);
    } else if (panel.firstElementChild?.dataset.mmaDirectQuests === 'all') {
        renderAllQuests(memory);
    } else if (!locationId && isViewingLocationPanel()) {
        const selectedLocationId = memory.selectedLocationId;
        if (selectedLocationId) renderLocationPanel(selectedLocationId, memory);
    }
    return true;
}

function refreshMapGenerationControls() {
    if (!isMapOverlayVisible()) return;
    const busy = Boolean(activeMapGeneration);
    document.querySelectorAll('#mma-window [data-action="refresh-all"], #mma-window [data-action="refresh-fresh"], #mma-window [data-action="refresh-location"], #mma-window [data-action="restore-previous-map"], #mma-window [data-action="discover"]').forEach(button => {
        const disabled = busy || (button.dataset.action === 'restore-previous-map'
            && !normalizePreviousMapSnapshot(getExistingMemory()?.previousMap));
        if (button.disabled !== disabled) button.disabled = disabled;
        const ariaBusy = busy ? 'true' : 'false';
        if (button.getAttribute('aria-busy') !== ariaBusy) button.setAttribute('aria-busy', ariaBusy);
    });
}

function beginMapGeneration(kind, locationId = '') {
    if (!lifecycleEnabled || !getStableChatSignature() || resettingNotebookKeys.has(getCurrentCharacterKey())) return null;
    if (activeMapGeneration) {
        pushDebugLog('map.generate.ignored', '이미 진행 중인 지도 요청이 있어 새 요청을 시작하지 않았습니다.', {
            activeKind: activeMapGeneration.kind,
            requestedKind: kind,
            locationId,
        });
        toast('이미 지도 정보를 읽는 중입니다.', 'info');
        return null;
    }
    const job = {
        id: `map-job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind,
        locationId,
        controller: new AbortController(),
        cancelled: false,
        startedAt: Date.now(),
        signature:getStableChatSignature(), metadata:safeContext()?.chatMetadata, epoch:lifecycleEpoch,
        connectionProfile: String(getSettings().connectionProfile || 'main').trim() || 'main',
    };
    activeMapGeneration = job;
    refreshMapGenerationControls();
    pushDebugLog('map.generate.job.start', '지도 생성 작업을 시작했습니다.', { id: job.id, kind, locationId });
    return job;
}

function cancelActiveMapGeneration(reason = 'cancelled') {
    const job = activeMapGeneration;
    if (!job) return false;
    job.cancelled = true;
    spellCasting = false;
    try { job.controller.abort(createMapGenerationCancelledError(reason)); } catch { /* noop */ }
    if (activeMapGeneration === job) activeMapGeneration = null;
    refreshMapGenerationControls();
    pushDebugLog('map.generate.job.cancel', '진행 중인 지도 생성 작업을 취소했습니다.', { id: job.id, kind: job.kind, reason });
    return true;
}

function assertCurrentMapGeneration(job) {
    if (!job || !lifecycleEnabled || job.epoch !== lifecycleEpoch || job.signature !== getStableChatSignature() || job.metadata !== safeContext()?.chatMetadata || job.cancelled || activeMapGeneration !== job || job.controller.signal.aborted) {
        throw createMapGenerationCancelledError(job?.cancelled ? 'cancelled' : 'stale response');
    }
}

function finishMapGeneration(job) {
    if (activeMapGeneration === job) activeMapGeneration = null;
    refreshMapGenerationControls();
    if (job) pushDebugLog('map.generate.job.end', '지도 생성 작업을 종료했습니다.', { id: job.id, kind: job.kind, cancelled: Boolean(job.cancelled) });
}


// Evaluate lorebooks using SillyTavern's own activation rules for separate-profile requests.
async function getActivatedWorldInfoForProfile(ctx) {
    if (typeof ctx.getWorldInfoPrompt !== 'function') {
        throw new Error('SillyTavern 로어북 활성화 기능을 사용할 수 없어 별도 프로필 요청을 중단했습니다.');
    }

    const { world_info_include_names, supportsScopedWorldInfoActivation } = await import('/scripts/world-info.js');
    const { getRegexedString, regex_placement } = await import('/scripts/extensions/regex/engine.js');
    const messages = (Array.isArray(ctx.chat) ? ctx.chat : []).filter(message => message && !message.is_system);
    const scanMessages = messages.map((message, index) => {
        const placement = message.is_user ? regex_placement.USER_INPUT : regex_placement.AI_OUTPUT;
        const content = getRegexedString(String(message.mes || message.message || ''), placement, {
            isPrompt: true,
            depth: messages.length - index - 1,
        });
            const name = String(message.name || (message.is_user ? getCurrentUserName() : getCurrentCharacterName()));
            return { ...message, mes: content, name };
    });
    const chatForWorldInfo = scanMessages.map(message => world_info_include_names ? message.name + ': ' + message.mes : message.mes).reverse();

    const vectorSettings = ctx.extensionSettings?.vectors;
    let scopedActivations = [];
    if (vectorSettings?.enabled_world_info && !ctx.extensionSettings?.disabledExtensions?.includes('vectors')) {
        if (supportsScopedWorldInfoActivation) {
            try {
                const { getVectorizedWorldInfo } = await import('/scripts/extensions/vectors/index.js');
                scopedActivations = await getVectorizedWorldInfo(scanMessages);
                pushDebugLog('request.profile.vector_lore', '현재 요청의 벡터 로어북을 조회했습니다.', {
                    entries: scopedActivations.map(({ world, uid }) => ({ world, uid })),
                });
            } catch (error) {
                pushDebugLog('request.profile.vector_lore.error', '벡터 검색 실패 후 키워드 로어북을 사용합니다.', {
                    error: String(error?.message || error),
                });
            }
        } else {
            pushDebugLog('request.profile.vector_lore.unavailable', '현재 SillyTavern에서 지도 전용 벡터 로어북 조회를 지원하지 않습니다.');
        }
    }

    const fields = typeof ctx.getCharacterCardFields === 'function'
        ? (ctx.getCharacterCardFields() || {})
        : {};
    const maxContext = Number(ctx.maxContext);
    const activated = await ctx.getWorldInfoPrompt(
        chatForWorldInfo,
        Number.isFinite(maxContext) && maxContext > 0 ? maxContext : 8192,
        true,
        {
            personaDescription: String(fields.persona || ctx.powerUserSettings?.persona_description || ''),
            characterDescription: String(fields.description || ''),
            characterPersonality: String(fields.personality || ''),
            characterDepthPrompt: String(fields.charDepthPrompt || ''),
            scenario: String(fields.scenario || ''),
            creatorNotes: String(fields.creatorNotes || ''),
            trigger: 'normal',
            ...(supportsScopedWorldInfoActivation ? { scopedActivations } : {}),
        },
    );

    const sections = [];
    const appendSection = (label, contents) => {
        const values = Array.isArray(contents) ? contents : [contents];
        const text = values.filter(value => typeof value === 'string' && value.trim()).join('\n');
        if (text) sections.push(label + '\n' + text);
    };
    appendSection('Before character', activated?.worldInfoBefore);
    appendSection('After character', activated?.worldInfoAfter);
    appendSection("Author's note (top)", activated?.anBefore);
    appendSection("Author's note (bottom)", activated?.anAfter);
    for (const depthEntry of activated?.worldInfoDepth || []) {
        appendSection('In-chat lore (depth ' + (depthEntry.depth ?? 0) + ', role ' + (depthEntry.role ?? 0) + ')', depthEntry.entries);
    }
    for (const example of activated?.worldInfoExamples || []) {
        appendSection('Example conversation', example.content);
    }
    // Named outlets remain excluded unless referenced explicitly, as in standard roleplay.
    if (!sections.length) return '';

    const lore = '[Activated World Info]\n' + sections.join('\n\n') + '\n[/Activated World Info]';
    pushDebugLog('request.profile.world_info', '별도 연결 프로필 요청에 활성 로어북을 포함합니다.', {
        sections: sections.length,
        characters: lore.length,
    });
    return lore;
}

async function generateQuietWithSelectedProfile(quietPrompt, jsonSchema = null, options = {}) {
    const settings = getSettings();
    const basePrompt = wireText(String(quietPrompt || ''));
    if (jsonSchema) jsonSchema = wireValue(jsonSchema);
    const prompt = isKoreanMapLocale()
        ? basePrompt
        : basePrompt + '\n\n[Output language]\nUse ' + getMapNarrativeLanguage() + ' for all user-visible prose, headings, descriptions, reviews, statuses, and fallback values. Preserve JSON field names, IDs, proper names, quoted source facts, and the English-only injectionText field. Translate Korean examples or default phrases into the selected output language rather than copying them literally.';
    const maxTokens = Number(options.maxTokens || 5000);
    const externalSignal = options.signal || null;
    const allowStructuredFallback = options.allowStructuredFallback !== false;
    const target = String(options.connectionProfile || settings.connectionProfile || 'main').trim();
    const ctx = stContext();

    if (!lifecycleEnabled || externalSignal?.aborted) throw createMapGenerationCancelledError('request was cancelled before start');

    if (!target || target === 'main') {
        // generateQuietPrompt uses ST's shared response-length state. Do not
        // overlap two Map main-API calls, even after a logical cancellation.
        // Never stop another extension's or the user's host generation.
        if (mainQuietRequestActive) throw new Error('이미 지도 정보를 읽는 중입니다.');
        mainQuietRequestActive = true;
        try {
        options.observeMapRequest?.({ route: 'main', quietPrompt: prompt, coverage: 'host-final-unobserved' });
        pushDebugLog('request.profile', '메인 API로 요청합니다.', { target: 'main', schema: Boolean(jsonSchema), maxTokens, promptLength: prompt.length });
        try {
            const result = jsonSchema
                ? await ctx.generateQuietPrompt({
                    quietPrompt: prompt,
                    jsonSchema,
                    responseLength: maxTokens,
                    maxTokens,
                    max_tokens: maxTokens,
                })
                : await ctx.generateQuietPrompt({
                    quietPrompt: prompt,
                    responseLength: maxTokens,
                    maxTokens,
                    max_tokens: maxTokens,
                });
            if (!lifecycleEnabled || externalSignal?.aborted) throw createMapGenerationCancelledError('request was cancelled before response commit');
            return result;
        } catch (error) {
            if (externalSignal?.aborted || isMapGenerationCancelledError(error)) throw createMapGenerationCancelledError('request was cancelled');
            if (jsonSchema && allowStructuredFallback && unsupportedOption(error, /json[_ -]?schema|response[_ -]?format|structured output/i)) {
                pushDebugLog('request.main.structured.error', '구조화 출력 미지원', requestFailure(error));
                options.observeMapRequest?.({ route: 'main', quietPrompt: prompt + getSchemaAwareJsonInstruction(jsonSchema), coverage: 'host-final-unobserved' });
                const fallback = await ctx.generateQuietPrompt({
                    quietPrompt: `${prompt}${getSchemaAwareJsonInstruction(jsonSchema)}`,
                    responseLength: maxTokens,
                    maxTokens,
                    max_tokens: maxTokens,
                });
                if (!lifecycleEnabled || externalSignal?.aborted) throw createMapGenerationCancelledError('request was cancelled before fallback response commit');
                return fallback;
            }
            pushDebugLog('request.main.failed', '메인 API 요청 실패', requestFailure(error));
            throw error;
        }
        } finally { mainQuietRequestActive = false; }
    }

    const Service = await getConnectionManagerRequestService();
    if (!Service?.sendRequest) {
        throw new Error('ConnectionManagerRequestService를 찾지 못해 확장 전용 프로필 요청을 보낼 수 없습니다.');
    }

    const profile = findCmProfile(target);
    if (!profile) {
        pushDebugLog('request.profile.missing', '선택한 확장 전용 프로필을 찾을 수 없습니다.', {
            target,
            available: getConnectionManagerProfilesRaw().map(p => ({ id: p.id, name: p.name })),
        });
        throw new Error(`선택한 확장 전용 프로필을 찾을 수 없습니다: ${target}`);
    }

    let lore = '';
    if (options.includeWorldInfo !== false) {
        const job = options.job;
        const signature = getStableChatSignature();
        if (job && job.worldInfoSignature === signature && job.worldInfoPromise) {
            lore = await job.worldInfoPromise;
        } else {
            const pending = getActivatedWorldInfoForProfile(ctx);
            if (job) {
                job.worldInfoSignature = signature;
                job.worldInfoPromise = pending;
            }
            try {
                lore = await pending;
            } catch (error) {
                if (job) job.worldInfoPromise = null;
                throw error;
            }
        }
    }
    if (!lifecycleEnabled || externalSignal?.aborted) throw createMapGenerationCancelledError('request was cancelled during lorebook scan');
    lore = wireText(lore);
    const finalPrompt = [lore, prompt].filter(Boolean).join('\n\n') + getSchemaAwareJsonInstruction(jsonSchema);
    const timeoutMs = 240000;
    const controller = new AbortController();
    const forwardExternalAbort = () => controller.abort(externalSignal?.reason || createMapGenerationCancelledError('request was cancelled'));
    if (externalSignal) externalSignal.addEventListener('abort', forwardExternalAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error(`Connection profile request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    try {
        pushDebugLog('request.profile.cm.try', 'ConnectionManagerRequestService로 확장 전용 프로필 요청을 보냅니다.', {
            promptLength: finalPrompt.length,
            loreLength: lore.length,
            maxTokens,
            schema: Boolean(jsonSchema),
            service: 'ConnectionManagerRequestService.sendRequest',
            includePreset: true,
            includeInstruct: false,
            timeoutMs,
        });

        const messages = [{ role: 'user', content: finalPrompt }];
        options.observeMapRequest?.({ route: 'profile', message: messages[0].content, lore, coverage: 'connection-manager-message' });
        const result = await Service.sendRequest(
            profile.id,
            messages,
            maxTokens,
            {
                stream: false,
                signal: controller.signal,
                extractData: true,
                includePreset: true,
                includeInstruct: false,
            },
            {}
        );
        if (externalSignal?.aborted || !lifecycleEnabled) throw createMapGenerationCancelledError('request was cancelled before response commit');
        const text = extractGeneratedText(result);
        if (!String(text || '').trim()) throw new Error('No message generated');
        if (jsonSchema && isEmptyObjectResponse(text)) throw new Error('Empty object response');
        return text;
    } catch (error) {
        if (externalSignal?.aborted || isMapGenerationCancelledError(error) || (controller.signal.aborted && !timedOut)) {
            pushDebugLog('request.profile.cm.cancelled', '확장 전용 프로필 요청을 취소했습니다.', {
                profileId: profile.id,
                profileName: profile.name,
            });
            throw createMapGenerationCancelledError('connection profile request was cancelled');
        }
        if (timedOut) {
            pushDebugLog('request.profile.cm.timeout', '확장 전용 프로필 요청 시간이 초과되었습니다.', {
                profileId: profile.id,
                profileName: profile.name,
                timeoutMs,
            });
            throw new Error(`Connection profile request timed out after ${timeoutMs}ms`);
        }
        pushDebugLog('request.profile.cm.error', '확장 전용 프로필 요청 실패', requestFailure(error));
        throw error;
    } finally {
        clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', forwardExternalAbort);
    }
}

async function reviewLocationIconsWithAi(map, options = {}) {
    const locations = Array.isArray(map?.locations) ? map.locations : [];
    if (!locations.length) return false;
    const allIds = locations.map(location => String(location?.id || '')).filter(Boolean);
    if (allIds.length !== locations.length) return false;
    const requestedTargetIds = Array.isArray(options.targetLocationIds)
        ? uniqueStrings(options.targetLocationIds.map(id => String(id || '').trim()).filter(Boolean), 12)
        : [];
    const ids = requestedTargetIds.length ? requestedTargetIds : allIds;
    const allIdSet = new Set(allIds);
    if (ids.some(id => !allIdSet.has(id))) return false;

    const job = options.job || null;
    const startChatSignature = options.startChatSignature || '';
    const hasMapSnapshot = Object.prototype.hasOwnProperty.call(options, 'startMap');
    const schema = getLocationIconReviewSchema(ids);
    pushDebugLog('map.icons.review.start', '장소 이모지 의미 검수를 시작합니다.', {
        locations: ids.length,
        maxTokens: LOCATION_ICON_REVIEW_MAX_TOKENS,
    });

    try {
        if (job) assertCurrentMapGeneration(job);
        if (startChatSignature) assertChatSignatureUnchanged(startChatSignature, 'map.icons.review');
        if (hasMapSnapshot) assertMapStateUnchanged(options.startMap, options.startMapRevision, 'map.icons.review');
        const rawText = await generateQuietWithSelectedProfile(
            buildLocationIconReviewPrompt(map, ids),
            schema,
            {
                maxTokens: LOCATION_ICON_REVIEW_MAX_TOKENS,
                signal: job?.controller?.signal,
                connectionProfile: job?.connectionProfile,
                // This is one optional review. If structured output itself
                // fails, keep the already valid map instead of retrying.
                allowStructuredFallback: false,
                includeWorldInfo: false,
            },
        );
        if (job) assertCurrentMapGeneration(job);
        if (startChatSignature) assertChatSignatureUnchanged(startChatSignature, 'map.icons.review');
        if (hasMapSnapshot) assertMapStateUnchanged(options.startMap, options.startMapRevision, 'map.icons.review');
        const parsed = parseJson(rawText, 'map.icons.review');
        if (!parsed || !applyReviewedLocationIcons(map, parsed, ids)) {
            pushDebugLog('map.icons.review.invalid', '이모지 검수 응답이 완전하지 않아 처음 생성된 이모지를 유지합니다.', {
                locations: ids.length,
            });
            return false;
        }
        pushDebugLog('map.icons.review.success', '장소 이모지 의미 검수를 완료했습니다.', {
            locations: ids.length,
        });
        return true;
    } catch (error) {
        if (isMapGenerationCancelledError(error) || job?.controller?.signal?.aborted) throw error;
        pushDebugLog('map.icons.review.error', '이모지 검수에 실패해 처음 생성된 이모지를 유지합니다.', {
            locations: ids.length,
            error: serializeForDebug(error),
        });
        return false;
    }
}


async function withConnectionProfile(fn) {
    // Deprecated in 2.5.3. Kept only so old helper references do not crash.
    return await fn();
}



// Prior map observations are context, not automatically established roleplay facts.
function buildMapContinuationMemory(previousMap, memory) {
    if (!isValidMapData(previousMap)) return '';
    const locations = (previousMap.locations || []).map(location => ({
        name: location.name,
        situation: stripLong(location.situation, 220),
        details: stripLong(location.details, 120),
        people: (location.present || []).slice(0, 6),
        clues: (location.clues || []).slice(0, 5),
    }));
    const events = (previousMap.events || []).map(event => {
        const place = previousMap.locations.find(location => location.id === event.locationId);
        return {
            title: event.title,
            location: place?.name || '',
            proposedState: String(event.status || 'available'),
            summary: stripLong(event.summary, 230),
            details: stripLong(event.details, 120),
        };
    });
    const footsteps = (previousMap.footsteps || []).map(footstep => ({
        name: footstep.label,
        location: previousMap.locations.find(location => location.id === footstep.locationId)?.name || '',
        activity: stripLong(footstep.status, 130),
    }));
    const discoveries = (memory?.discoveries || []).slice(0, 12).map(item => ({
        name: item.title,
        location: item.locationName,
        observation: stripLong(item.observation, 130),
        evidence: item.evidenceLevel || 'inferred',
    }));
    return '\n\n[Previous map: continuity reference, not unquestionable canon]\n'
        + wireJson({
            area: previousMap.regionName,
            time: previousMap.timeHint,
            overview: stripLong(previousMap.worldSummary, 250),
            locations, footsteps, events, discoveries,
        })
        + '\nKeep established names and confirmed geography consistent when still in the same mapped area. Update current activities, positions, and conditions only when the more recent roleplay supplies a reason. Previous map quests and discoveries are proposed observations, not automatically completed events or user-accepted canon. Do not silently resolve them, invent off-screen outcomes, force a quest, or retell old events as newly discovered facts. If the scene moves to a different region, map that new region instead. Recent roleplay and explicitly confirmed facts take priority over old map guesses.\n';
}

// Identity alignment only for exact names; never join lookalike NPCs or places.
function sameContinuedMapArea(previousMap, nextMap) {
    const a = normalizeDiscoveryText(previousMap?.regionName);
    const b = normalizeDiscoveryText(nextMap?.regionName);
    if (!a || !b) return false; // An unknown area is not safe to merge by name.
    return a === b || (a.length >= 6 && b.includes(a)) || (b.length >= 6 && a.includes(b));
}

function preserveContinuedMapIdentities(previousMap, nextMap) {
    if (!isValidMapData(previousMap) || !isValidMapData(nextMap) || !sameContinuedMapArea(previousMap, nextMap)) return nextMap;
    const key = value => normalizeDiscoveryText(value);
    const oldLocations = new Map(previousMap.locations.map(location => [key(location.name), location]));
    const idChanges = new Map();
    const usedIds = new Set();
    for (const location of nextMap.locations) {
        const prev = oldLocations.get(key(location.name));
        const oldId = String(prev?.id || '');
        const newId = String(location.id || '');
        if (oldId && !usedIds.has(oldId)) {
            location.id = oldId;
            idChanges.set(newId, oldId);
        }
        usedIds.add(String(location.id));
    }
    const relinkId = id => idChanges.get(String(id || '')) || id;
    nextMap.currentLocationId = relinkId(nextMap.currentLocationId);
    for (const person of nextMap.footsteps || []) person.locationId = relinkId(person.locationId);
    for (const event of nextMap.events || []) event.locationId = relinkId(event.locationId);
    const prevEvents = new Map((previousMap.events || []).map(event => {
        const loc = previousMap.locations.find(l => l.id === event.locationId);
        return [key(event.title) + '|' + key(loc?.name), event];
    }));
    for (const event of nextMap.events || []) {
        const loc = nextMap.locations.find(l => l.id === event.locationId);
        const prior = prevEvents.get(key(event.title) + '|' + key(loc?.name));
        if (prior) {
            event.id = prior.id;
            event.status = prior.status || 'available';
        }
    }
    const oldPeople = new Map((previousMap.footsteps || [])
        .filter(fp => fp.visibleName !== false)
        .map(fp => [key(fp.label), fp]));
    for (const fp of nextMap.footsteps || []) {
        if (fp.visibleName === false) continue;
        const prior = oldPeople.get(key(fp.label));
        if (prior) fp.id = prior.id;
    }
    for (const loc of nextMap.locations) {
        loc.eventIds = (nextMap.events || []).filter(event => event.locationId === loc.id).map(event => event.id);
    }
    return nextMap;
}

let stagedMapFactAudit = null;

// Isolated QA can register reviewed bindings once for the current chat. The
// callback is opt-in and has no persistence or network behavior of its own.
export function stageMapFactAudit(bindings, onReport) {
    const chat = getStableChatSignature();
    if (!chat || !Array.isArray(bindings) || typeof onReport !== 'function') throw new TypeError('Fact audit needs an active chat, bindings, and a report callback.');
    stagedMapFactAudit = { chat, bindings: structuredClone(bindings), onReport };
}

function reportMapFacts(parsed, rawText, sources, request, staged) {
    try {
        // The main API builds the provider payload inside ST. A submitted
        // quiet prompt alone cannot establish its final source coverage.
        const sent = request?.route === 'profile' ? Object.fromEntries(
            Object.entries({ ...sources, lore: request.lore }).filter(([, text]) => text && request.message.includes(text))
        ) : {};
        const contract = buildSourceFactContract(sent, staged?.bindings);
        const report = auditMapFacts(parsed, contract);
        pushDebugLog('map.generate.fact_audit', '지도 사실 검토 결과를 기록했습니다.', {
            mode: report.meta.mode, coverage: request?.coverage || 'unobserved',
            sections: Object.keys(sent), scope: report.meta.scopeKind,
            issues: [...report.blockers, ...report.review].slice(0, 20).map(({ code, path }) => ({ code, path })),
            unverified: contract.unverified.length,
        });
        staged?.onReport({ request, sent, contract: structuredClone(contract), report, rawText });
        return contract;
    } catch {
        pushDebugLog('map.generate.fact_audit.error', '사실 검토 기록을 생성하지 못했습니다. 지도 생성은 계속합니다.');
    }
}

function preserveReviewedMapThread(map, contract) {
    const location = map.locations.find(place => place.id === map.currentLocationId);
    if (!location) return;
    const thread = contract?.evidence?.find(row => {
        if (row.kind !== 'unresolvedThread' || row.status !== 'unconfirmed') return false;
        const { locationName, clue, topic } = row.value ?? {};
        return locationName === location.name && typeof clue === 'string' && clue.trim() && clue.length <= 220
            && typeof topic === 'string' && topic.trim() && clue.includes(topic)
            && row.sources.some(source => source.quote === clue)
            && row.sources.some(source => source.quote.includes(locationName));
    });
    if (!thread) return;
    const { clue, topic } = thread.value;
    // Preserve only the independent source wording and never duplicate a
    // subject which the model already used anywhere in the map prose.
    if (map.locations.some(place => [place.situation, place.details, ...place.clues].some(text => text.includes(topic)))
        || map.events.some(event => [event.title, event.summary, event.details].some(text => text.includes(topic)))) return;
    if (location.clues.length < 10) location.clues.push(clue);
    else location.details = [location.details, clue].filter(Boolean).join(' ');
    pushDebugLog('map.thread.retained', '현재 장소에 확인된 미해결 단서의 원문을 보존했습니다.');
}

async function generateMap(force = false, options = {}) {
    const memory = ensureMemory();
    const hadMapBefore = isValidMapData(memory.map);
    if (memory.map && !force) {
        pushDebugLog('map.generate.skip', '저장된 지도 메모리를 사용합니다.');
        renderMapView();
        return;
    }

    const outputMode = getOutputModeKey();
    const modeConfig = OUTPUT_MODE_CONFIGS[outputMode];
    const mapSchema = getMapSchema(outputMode);
    const continuePrevious = hadMapBefore && force && options.freshStart !== true;
    const job = beginMapGeneration(force ? (continuePrevious ? 'refresh-continue' : 'refresh-all') : 'generate-map');
    if (!job) return;
    const startMap = memory.map;
    const startMapRevision = memory.mapRevision;
    // Keep the old map in-flight only. A failed refresh must not create a stale
    // ↩️ target; commit this snapshot only when the new map succeeds.
    const rollbackSnapshot = force && hadMapBefore
        ? createPreviousMapSnapshot(memory, 'refresh-all')
        : null;
    const startChatSignature = rememberCurrentChatSignature?.() || getStableChatSignature();
    const stagedAudit = stagedMapFactAudit?.chat === startChatSignature ? stagedMapFactAudit : null;
    stagedMapFactAudit = null;
    pushDebugLog('map.generate.start', force ? 'force refresh' : 'open/generate', {
        jobId: job.id,
        notebookKey: getCurrentCharacterKey(),
        connectionProfile: job.connectionProfile,
        outputMode,
        maxTokens: modeConfig.mapMaxTokens,
        chatSignature: startChatSignature || '(unknown)',
    });

    try {
        await withLoader(getThemeConfig().castingText, async () => {
            const sources = getMapPromptSources();
            let factRequest;
            const prompt = buildMapPrompt(outputMode, sources) + (continuePrevious ? buildMapContinuationMemory(startMap, memory) : '');
            pushDebugLog('request.start', '지도 생성 요청 시작', {
                jobId: job.id,
                promptLength: prompt.length,
                recentChatLimit: 10,
                schema: true,
                outputMode,
                maxTokens: modeConfig.mapMaxTokens,
                profile: job.connectionProfile,
            });
            const rawText = await generateQuietWithSelectedProfile(prompt, mapSchema, {
                maxTokens: modeConfig.mapMaxTokens,
                signal: job.controller.signal,
                connectionProfile: job.connectionProfile,
                job,
                observeMapRequest: request => { factRequest = request; },
            });
            assertCurrentMapGeneration(job);
            pushDebugLog('response.received', `지도 생성 응답 수신: ${String(rawText || '').length}자`, {
                jobId: job.id,
                empty: !rawText,
                length: String(rawText || '').length,
            });
            const parsed = parseJson(rawText, 'map.generate');
            if (!parsed) throw new Error('모델 응답을 지도 JSON 형식으로 읽지 못했습니다.');
            const endChatSignature = getStableChatSignature();
            if (startChatSignature && endChatSignature && startChatSignature !== endChatSignature) {
                cancelActiveMapGeneration('chat changed during generation');
                throw createMapGenerationCancelledError('chat changed during generation');
            }
            assertCurrentMapGeneration(job);
            const factContract = reportMapFacts(parsed, rawText, sources, factRequest, stagedAudit);
            const normalizedMap = normalizeMap(parsed, { source: 'full-generation', outputMode });
            preserveReviewedMapThread(normalizedMap, factContract);
            if (continuePrevious) preserveContinuedMapIdentities(startMap, normalizedMap);
            await repairFootstepRosterIfNeeded(normalizedMap, outputMode, job);
            await reviewLocationIconsWithAi(normalizedMap, {
                job,
                startChatSignature,
                startMap,
                startMapRevision,
            });
            const finalChatSignature = getStableChatSignature();
            if (startChatSignature && finalChatSignature && startChatSignature !== finalChatSignature) {
                cancelActiveMapGeneration('chat changed during map review');
                throw createMapGenerationCancelledError('chat changed during map review');
            }
            const freshMemory = ensureMemory();
            assertCurrentMapGeneration(job);
            assertMapStateUnchanged(startMap, startMapRevision, 'map.generate');
            const prior = {map:freshMemory.map,mapRevision:freshMemory.mapRevision,previousMap:freshMemory.previousMap,discoveries:clone(freshMemory.discoveries),selectedLocationId:freshMemory.selectedLocationId,generatedAt:freshMemory.generatedAt,lastAction:freshMemory.lastAction};
            if (rollbackSnapshot) commitPreviousMapSnapshot(freshMemory, rollbackSnapshot);
            freshMemory.map = normalizedMap;
            freshMemory.mapRevision = createMapRevisionToken();
            if (continuePrevious && sameContinuedMapArea(startMap, normalizedMap)) reconcileTransientDiscoveries(freshMemory, normalizedMap);
            else freshMemory.discoveries = [];
            freshMemory.selectedLocationId = normalizedMap.currentLocationId;
            freshMemory.generatedAt = nowStamp();
            freshMemory.lastAction = continuePrevious ? 'refresh-continue' : 'refresh-all';
            const questCounts = normalizedMap.events.reduce((counts, event) => {
                const scope = event?.questScope;
                if (scope === 'world') counts.worldEvents += 1;
                else if (scope === 'personal') counts.personalEvents += 1;
                else counts.legacyEvents += 1;
                return counts;
            }, { worldEvents: 0, personalEvents: 0, legacyEvents: 0 });
            pushDebugLog('map.generate.normalized', '지도 데이터 정규화 성공', {
                jobId: job.id,
                locations: normalizedMap?.locations?.length || 0,
                footsteps: normalizedMap?.footsteps?.length || 0,
                events: normalizedMap?.events?.length || 0,
                ...questCounts,
                outputMode,
                maxTokens: modeConfig.mapMaxTokens,
                notebookKey: freshMemory.sharedNotebookKey,
            });
            const minimums = outputMode === 'saver'
                ? { locations: 4, worldEvents: 2 }
                : { locations: 6, worldEvents: 3 };
            const worldQuestCount = questCounts.worldEvents || (questCounts.legacyEvents ? normalizedMap.events.length : 0);
            if (normalizedMap.locations.length < minimums.locations || worldQuestCount < minimums.worldEvents) {
                pushDebugLog('map.generate.partial', '목표 개수보다 적지만 유효한 지도 결과를 저장합니다.', {
                    outputMode,
                    locations: normalizedMap.locations.length,
                    events: normalizedMap.events.length,
                    ...questCounts,
                    targetMinimums: minimums,
                });
            }
            const committedRevision = freshMemory.mapRevision;
            if (!await saveMemory(freshMemory)) {
                if (getExistingMemory() === freshMemory && freshMemory.mapRevision === committedRevision) Object.assign(freshMemory,prior);
                return;
            }
            assertCurrentMapGeneration(job);
            syncExtensionPrompt();
            const rendered = refreshVisibleMapAfterBackgroundUpdate({ forceMapView: !hadMapBefore });
            if (force || !rendered) {
                toast(isBonbonTheme()
                    ? (force ? '게임판을 새로 배치했습니다.' : '게임판 준비가 끝났습니다.')
                    : isModernTheme()
                        ? (force ? '현재 작전 구역의 위치 신호를 다시 확보했습니다.' : getMapActivationCompleteText())
                        : (force ? '지도 새로고침이 완료되었습니다.' : '지도 출력이 완료되었습니다.'), 'success');
            }
        });
    } finally {
        finishMapGeneration(job);
    }
}

function askMapConfirmation(message, { title, confirmLabel, cancelLabel } = {}) {
    const host = document.getElementById('mma-window');
    if (!host || activeMapConfirmation) return Promise.resolve(null);

    const dialog = document.createElement('dialog');
    dialog.className = 'mma-map-confirm';
    dialog.setAttribute('aria-labelledby', 'mma-map-confirm-title');
    dialog.setAttribute('aria-describedby', 'mma-map-confirm-message');
    dialog.innerHTML = `
        <section class="mma-discovery-confirm">
            <h3 id="mma-map-confirm-title">${escapeHtml(title || localizeMapUiText('지도'))}</h3>
            <p id="mma-map-confirm-message">${escapeHtml(message)}</p>
            <div class="mma-discovery-confirm-actions">
                <button type="button" data-map-cancel autofocus>${escapeHtml(cancelLabel || localizeMapUiText('취소'))}</button>
                <button type="button" data-map-confirm>${escapeHtml(confirmLabel || localizeMapUiText('확인'))}</button>
            </div>
        </section>`;

    return new Promise(resolve => {
        const finish = (result = null) => {
            if (activeMapConfirmation !== finish) return;
            activeMapConfirmation = null;
            if (dialog.open) dialog.close();
            dialog.remove();
            resolve(result);
        };
        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            finish();
        });
        dialog.addEventListener('close', () => finish());
        dialog.querySelector('[data-map-cancel]').addEventListener('click', () => finish(false));
        dialog.querySelector('[data-map-confirm]').addEventListener('click', () => finish(true));

        activeMapConfirmation = finish;
        host.appendChild(dialog);
        try {
            dialog.showModal();
        } catch {
            finish();
        }
    });
}

function confirmDiscoveryGeneration() {
    const ui = getDiscoveryUiConfig();
    return askMapConfirmation(ui.question, { title: ui.name, confirmLabel: ui.confirm });
}

async function requestDiscoveryGeneration() {
    if (activeMapGeneration) {
        toast('이미 지도 정보를 읽는 중입니다.', 'info');
        return;
    }
    if (!isValidMapData(ensureMemory().map)) {
        toast('먼저 지도를 생성해 주세요.', 'info');
        return;
    }
    if (await confirmDiscoveryGeneration()) await generateDiscoveries();
}

async function generateDiscoveries() {
    const outputMode = getOutputModeKey();
    const modeConfig = OUTPUT_MODE_CONFIGS[outputMode];
    const schema = getDiscoverySchema(outputMode);
    const ui = getDiscoveryUiConfig();
    const job = beginMapGeneration('discoveries');
    if (!job) return;
    const startChatSignature = rememberCurrentChatSignature?.() || getStableChatSignature();
    pushDebugLog('discovery.generate.start', '주변 발견 요청을 시작했습니다.', {
        jobId: job.id,
        outputMode,
        maxTokens: modeConfig.discoveryMaxTokens,
        chatSignature: startChatSignature || '(unknown)',
    });
    try {
        await withLoader(ui.loader, async () => {
            const prompt = buildDiscoveryPrompt(outputMode);
            const rawText = await generateQuietWithSelectedProfile(prompt, schema, {
                maxTokens: modeConfig.discoveryMaxTokens,
                signal: job.controller.signal,
                connectionProfile:job.connectionProfile,
            });
            assertCurrentMapGeneration(job);
            const parsed = parseJson(rawText, 'discovery.generate');
            if (!parsed) throw new Error('모델 응답을 주변 발견 JSON 형식으로 읽지 못했습니다.');
            const endChatSignature = getStableChatSignature();
            if (startChatSignature && endChatSignature && startChatSignature !== endChatSignature) {
                cancelActiveMapGeneration('chat changed during discovery generation');
                throw createMapGenerationCancelledError('chat changed during discovery generation');
            }
            assertCurrentMapGeneration(job);
            const memory = ensureMemory();
            const items = normalizeDiscoveries(parsed, memory.map, memory.discoveryHistory, outputMode);
            assertCurrentMapGeneration(job);
            const prior = {discoveries:memory.discoveries,discoveryHistory:clone(memory.discoveryHistory),discoveryGeneratedAt:memory.discoveryGeneratedAt,lastAction:memory.lastAction};
            memory.discoveries = items;
            memory.discoveryGeneratedAt = nowStamp();
            appendDiscoveryHistory(memory, items);
            memory.lastAction = 'discoveries';
            if (!await saveMemory(memory)) {
                if (getExistingMemory() === memory && memory.discoveries === items) Object.assign(memory,prior);
                return;
            }
            assertCurrentMapGeneration(job);
            const expectedMinimum = outputMode === 'saver' ? 3 : 5;
            if (items.length < expectedMinimum) {
                pushDebugLog('discovery.generate.partial', '목표 개수보다 적지만 유효한 주변 발견을 표시합니다.', {
                    outputMode,
                    accepted: items.length,
                    targetMinimum: expectedMinimum,
                });
            }
            if (isMapOverlayVisible()) {
                refreshMapCanvasMarkers(memory);
                renderDiscoveryListPanel();
            }
            toast(isBonbonTheme()
                ? mapUiFormat('boardDiscoveries', items.length)
                : mapUiFormat('showDiscoveryCount', localizeMapUiText(ui.panelTitle), items.length), 'success');
            pushDebugLog('discovery.generate.success', '주변 발견을 저장했습니다.', {
                outputMode,
                count: items.length,
                history: memory.discoveryHistory.length,
            });
        }, { errorTitle: mapUiFormat('actionFailed', localizeMapUiText(ui.name)), renderFailurePanel: false });
    } finally {
        finishMapGeneration(job);
    }
}

async function refreshLocation(locationId) {
    const memory = ensureMemory();
    const map = memory.map;
    if (!map) return;
    const location = map.locations.find(l => l.id === locationId);
    if (!location) return;

    const job = beginMapGeneration('refresh-location', locationId);
    if (!job) return;
    const startChatSignature = rememberCurrentChatSignature?.() || getStableChatSignature();
    const startMapRevision = memory.mapRevision;
    // Keep the complete pre-refresh map until this location update succeeds.
    const rollbackSnapshot = createPreviousMapSnapshot(memory, 'refresh-location');
    try {
        await withLoader('이 장소만 다시 살피는 중...', async () => {
            const rawText = await generateQuietWithSelectedProfile(
                buildLocationRefreshPrompt(location),
                LOCATION_SCHEMA,
                {
                    maxTokens: 6500,
                    signal: job.controller.signal,
                    connectionProfile: job.connectionProfile,
                }
            );
            assertCurrentMapGeneration(job);
            const parsed = parseJson(rawText, 'location.refresh');
            if (!parsed?.location) {
                toast('장소 새로고침에 실패했습니다. 다시 시도하십시오.', 'warning');
                return;
            }
            const normalized = normalizeMap({
                ...map,
                // The focused review below may replace it, but an optional
                // review failure must not discard the place's last valid icon.
                locations: map.locations.map(l => l.id === locationId ? {
                    ...parsed.location,
                    id: location.id,
                    name: location.name,
                    icon: location.icon,
                } : l),
                events: mergeLocationEvents(map.events, parsed.events || [], locationId),
                footsteps: mergeLocationFootsteps(map.footsteps, parsed.footsteps || [], locationId),
            }, {preserveEventStatuses:new Map(map.events.map(event=>[event.id,event.status]))});
            await reviewLocationIconsWithAi(normalized, {
                job,
                startChatSignature,
                startMap: map,
                startMapRevision,
                targetLocationIds: [locationId],
            });
            assertCurrentMapGeneration(job);
            assertChatSignatureUnchanged(startChatSignature, 'location.refresh');
            assertMapStateUnchanged(map, startMapRevision, 'location.refresh');
            const prior = {map:memory.map,mapRevision:memory.mapRevision,previousMap:memory.previousMap,selectedLocationId:memory.selectedLocationId,generatedAt:memory.generatedAt,lastAction:memory.lastAction};
            if (rollbackSnapshot) commitPreviousMapSnapshot(memory, rollbackSnapshot);
            memory.map = normalized;
            memory.mapRevision = createMapRevisionToken();
            // Do not pull the user back to this place if they chose another
            // location or opened the notebook while this request was running.
            if (!memory.selectedLocationId) memory.selectedLocationId = locationId;
            memory.generatedAt = nowStamp();
            memory.lastAction = 'refresh-location';
            const committedRevision = memory.mapRevision;
            if (!await saveMemory(memory)) {
                if (getExistingMemory() === memory && memory.mapRevision === committedRevision) Object.assign(memory,prior);
                return;
            }
            assertCurrentMapGeneration(job);
            syncExtensionPrompt();
            refreshVisibleMapAfterBackgroundUpdate({ locationId });
            toast(isBonbonTheme()
                ? mapUiFormat('tileRefreshed', location.name)
                : mapUiFormat('locationRefreshed', location.name), 'success');
        });
    } finally {
        finishMapGeneration(job);
    }
}



function isFootstepProfileCurrent(profile, footstep, map = ensureMemory().map) {
    if (!profile || !footstep || !map) return false;
    const location = (map.locations || []).find(item => item.id === footstep.locationId);
    const sourceLocationId = String(profile.sourceLocationId || '');
    const hasSourceStatus = Object.prototype.hasOwnProperty.call(profile, 'sourceStatus');
    const sourceMapGeneratedAt = String(profile.sourceMapGeneratedAt || '');
    const sourceStatus = String(profile.sourceStatus || '').replace(/\s+/g, ' ').trim();
    const liveStatus = String(footstep.status || '').replace(/\s+/g, ' ').trim();
    // Profiles saved before source provenance existed must be refreshed once.
    // Otherwise an old activity at the same place can be mistaken for a current signal.
    if (!sourceLocationId || !hasSourceStatus || !sourceMapGeneratedAt) return false;
    if (sourceMapGeneratedAt !== getMapLinkStamp(ensureMemory(), map)) return false;
    if (sourceLocationId && sourceLocationId !== String(footstep.locationId || '')) return false;
    if (sourceStatus && liveStatus && sourceStatus !== liveStatus) return false;
    if (!sourceLocationId && profile.currentLocation && location?.name) {
        const cachedLocation = normalizeDiscoveryText(profile.currentLocation);
        const liveLocation = normalizeDiscoveryText(location.name);
        if (cachedLocation && liveLocation && cachedLocation !== liveLocation
            && !cachedLocation.includes(liveLocation) && !liveLocation.includes(cachedLocation)) return false;
    }
    return true;
}

function normalizeFootstepProfile(raw, footstep) {
    const map = ensureMemory().map;
    const location = map?.locations?.find(l => l.id === footstep.locationId);
    const obj = raw && typeof raw === 'object' ? raw : {};
    const fallbackName = footstep.visibleName === false ? '???' : footstep.label;
    const resolvedName = String(obj.name || fallbackName || '???');
    const ageBasis = String(obj.ageBasis || '별도 연령 근거가 확인되지 않음');
    const ageContext = [
        map?.regionName,
        map?.timeHint,
        map?.worldSummary,
        location?.name,
        location?.situation,
        obj.characterInfo,
    ].filter(Boolean).join(' ');
    return {
        id: footstep.id,
        footstepId: footstep.id,
        name: resolvedName,
        gender: String(obj.gender || '장면에서 확인되지 않음'),
        age: normalizePersonAge(obj.age, ageBasis, { name: resolvedName, contextText: ageContext, subjectText: obj.characterInfo }),
        ageBasis,
        characterInfo: String(obj.characterInfo || obj.info || obj.description || `${fallbackName || '이 인물'}에 대한 정보가 아직 또렷하게 읽히지 않는다.`),
        currentMood: String(obj.currentMood || obj.mood || '뚜렷하게 읽히지 않음'),
        currentLocation: String(obj.currentLocation || location?.name || '알 수 없는 위치'),
        currentActivity: String(obj.currentActivity || obj.activity || footstep.status || '지도 위에서 움직임이 희미하게 보인다.'),
        relationshipWithUser: String(obj.relationshipWithUser || obj.relationship || '직접적 접점 없음'),
        lastEncounterWithUser: String(obj.lastEncounterWithUser || obj.lastEncounter || obj.lastMetUser || '직접 마주친 기록은 아직 확인되지 않는다.'),
        currentTask: String(obj.currentTask || obj.task || '현재 목적이 또렷하게 드러나지 않음'),
        thoughts: String(obj.thoughts || obj.innerThoughts || '속내는 양피지 위에서 흐릿하게 번진다.'),
        pocketContents: normalizeStringArray(obj.pocketContents || obj.pockets || obj.items || [], ['흐릿하게 번진 작은 인벤토리'], 6),
        hooks: normalizeStringArray(obj.hooks || obj.clues || [], [], 4),
        injectionText: String(obj.injectionText || ''),
        sourceLocationId: String(obj.sourceLocationId || footstep.locationId || ''),
        sourceStatus: String(obj.sourceStatus || footstep.status || ''),
        sourceMapGeneratedAt: String(obj.sourceMapGeneratedAt || getMapLinkStamp()),
        generatedAt: nowStamp(),
    };
}

function getFootstepLoaderText(footstep) {
    const label = footstep?.visibleName === false ? '???' : (footstep?.label || localizeMapUiText('타겟'));
    if (isModernTheme()) return mapUiFormat('inspectTarget', label);
    if (isBonbonTheme()) return mapUiFormat('inspectPiece', label);
    return mapUiFormat('inspectFootstep', label);
}

async function getOrGenerateFootstepProfile(footstepId) {
    const memory = ensureMemory();
    const map = memory.map;
    const footstep = map?.footsteps?.find(fp => fp.id === footstepId);
    if (!footstep) return null;
    if (memory.footstepProfiles?.[footstepId] && isFootstepProfileCurrent(memory.footstepProfiles[footstepId], footstep, map)) {
        const saved = memory.footstepProfiles[footstepId];
        const normalized = normalizeFootstepProfile(saved, footstep);
        normalized.generatedAt = saved.generatedAt || normalized.generatedAt;
        memory.footstepProfiles = { ...(memory.footstepProfiles || {}), [footstepId]: normalized };
        return normalized;
    }

    const job = beginAuxiliaryJob('footstep', memory, footstepId);
    if (!job) return null;
    const startRevision = memory.mapRevision;
    let profile = null;
    try {
    const startChatSignature = rememberCurrentChatSignature?.() || getStableChatSignature();
    const footstepSnapshot = {
        id: footstep.id,
        locationId: footstep.locationId,
        status: footstep.status,
    };
    await withLoader(getFootstepLoaderText(footstep), async () => {
        let rawText = '';
        rawText = await generateQuietWithSelectedProfile(buildFootstepProfilePrompt(footstep), FOOTSTEP_PROFILE_SCHEMA, auxiliaryRequestOptions(job, 5000));
        assertAuxiliaryJob(job);
        assertMapStateUnchanged(map, startRevision, 'footstep.profile');
        assertChatSignatureUnchanged(startChatSignature, 'footstep.profile');
        assertMapSnapshotUnchanged(map, 'footstep.profile', footstepSnapshot);
        const parsed = parseJson(rawText, 'footstep.profile');
        if (!parsed) throw new Error('인물 상태 응답을 JSON 형식으로 읽지 못했습니다.');
        const ageChecked = await repairAgeEvidenceIfNeeded(parsed, parsed.name || footstep.label, auxiliaryRequestOptions(job,700));
        assertAuxiliaryJob(job);
        assertMapStateUnchanged(map, startRevision, 'footstep.profile');
        assertChatSignatureUnchanged(startChatSignature, 'footstep.profile');
        assertMapSnapshotUnchanged(map, 'footstep.profile', footstepSnapshot);
        profile = normalizeFootstepProfile(ageChecked, footstep);
        memory.footstepProfiles = { ...(memory.footstepProfiles || {}), [footstepId]: profile };
        const saved = await saveMemory(memory);
        if (!saved) { profile = null; return; }
        assertAuxiliaryJob(job);
    });
    try { assertAuxiliaryJob(job); } catch { return null; }
    return profile;
    } finally { finishAuxiliaryJob(job); }
}


function getFootstepActivationHint(footstep) {
    if (!footstep) return '';
    const label = footstep.visibleName === false ? '???' : footstep.label;
    const status = String(footstep.status || '').replace(/\s+/g, ' ').trim();
    if (!status) return '';
    const compact = status.length > 95 ? `${status.slice(0, 95).trim()}…` : status;
    return `${label || '이 발자국'}: ${compact}`;
}

async function handleFootstepClick(footstepId) {
    const memory = ensureMemory();
    const map = memory.map;
    const revision = memory.mapRevision;
    const panel = document.getElementById('mma-side-panel')?.firstElementChild;
    const current = () => lifecycleEnabled && getExistingMemory() === memory && memory.map === map && memory.mapRevision === revision && isMapOverlayVisible() && document.getElementById('mma-side-panel')?.firstElementChild === panel;
    const footstep = map?.footsteps?.find(fp => fp.id === footstepId);
    if (!footstep) return;
    if (memory.footstepProfiles?.[footstepId] && isFootstepProfileCurrent(memory.footstepProfiles[footstepId], footstep, memory.map)) {
        const profile = await getOrGenerateFootstepProfile(footstepId);
        if (profile && current()) renderFootstepPanel(footstepId);
        return;
    }
    const label = footstep.visibleName === false ? '???' : footstep.label;
    const hint = getFootstepActivationHint(footstep);
    const confirmMessage = mapUiFormat('footstep', label) + (hint ? mapUiFormat('signal', hint) : '');
    if (!await askMapConfirmation(confirmMessage) || !current()) return;
    const profile = await getOrGenerateFootstepProfile(footstepId);
    if (profile && current()) renderFootstepPanel(footstepId);
}


function cleanProfileDisplayValue(value, replacement) {
    const text = String(value || '').trim();
    if (!text || /(불명|미상|알 수 없음|알수없음|unknown|n\/a|확인 불가|확인불가)/i.test(text)) return replacement;
    return text;
}

function renderFootstepPanel(footstepId) {
    if (!isMapOverlayVisible()) return;
    const panel = document.getElementById('mma-side-panel');
    if (!panel) return;
    syncQuestViewButton(false);
    const memory = ensureMemory();
    const map = memory.map;
    const footstep = map?.footsteps?.find(fp => fp.id === footstepId);
    let profile = memory.footstepProfiles?.[footstepId];
    if (!footstep || !profile) return;
    if (!profile.characterInfo || !profile.lastEncounterWithUser || !Array.isArray(profile.pocketContents)) {
        profile = normalizeFootstepProfile(profile, footstep);
        memory.footstepProfiles[footstepId] = profile;
        saveMemory();
    }
    const location = map?.locations?.find(l => l.id === footstep.locationId);
    panel.innerHTML = `
        <div class="mma-place-card mma-footstep-card">
            <header class="mma-place-header">
                <div><span class="mma-place-icon">${isModernTheme() ? '●' : (isBonbonTheme() ? '<span class="mma-bonbon-mini-pawn" aria-hidden="true">♟</span>' : '👣')}</span><strong>${escapeHtml(profile.name)}</strong></div>
                <button aria-label="위치 카드로 돌아가기" title="위치 카드로 돌아가기" data-action="back">${mapControlIcon('reply', '↩')}</button>
            </header>
            <section class="mma-info-block">
                <h4>🪪 정보</h4>
                <ul>
                    <li><b>이름</b>: ${escapeHtml(profile.name)}</li>
                    <li><b>성별</b>: ${escapeHtml(cleanProfileDisplayValue(profile.gender, '장면 기준 추정 필요'))}</li>
                    <li><b>나이</b>: ${escapeHtml(cleanProfileDisplayValue(profile.age, '장면 기준 나잇대 추정 필요'))}</li>
                    <li><b>현재 위치</b>: ${escapeHtml(profile.currentLocation || location?.name || '알 수 없음')}</li>
                    <li><b>현재 기분</b>: ${escapeHtml(profile.currentMood)}</li>
                </ul>
                <p>${escapeHtml(profile.characterInfo)}</p>
            </section>
            <section class="mma-info-block">
                <h4>🤝 유저와의 관계 및 친밀도</h4>
                <p>${escapeHtml(profile.relationshipWithUser)}</p>
            </section>
            <section class="mma-info-block">
                <h4>🕰️ 가장 최근 마주친 순간</h4>
                <p>${escapeHtml(profile.lastEncounterWithUser)}</p>
            </section>
            <section class="mma-info-block">
                <h4>🎭 지금 하고 있는 행동</h4>
                <p>${escapeHtml(profile.currentActivity)}</p>
            </section>
            <section class="mma-info-block">
                <h4>💭 지금 무슨 생각을 하는지</h4>
                <p>${escapeHtml(profile.thoughts)}</p>
            </section>
            <section class="mma-info-block">
                <h4>🎒 인벤토리</h4>
                <ul>${(profile.pocketContents || []).map(item => `<li>${escapeHtml(item)}</li>`).join('') || '<li>뚜렷하게 읽히지 않음</li>'}</ul>
            </section>
            ${profile.hooks?.length ? `<section class="mma-info-block"><h4>✨ 따라갈 만한 단서</h4><ul>${profile.hooks.map(h => `<li>${escapeHtml(h)}</li>`).join('')}</ul></section>` : ''}
            <footer class="mma-place-actions">
                <button data-action="track" title="이 인물의 이후 위치 변화를 수첩에서 다시 확인합니다.">${mapControlIcon('eye')} 이후 동선 추적</button>
                <button data-action="actions">${mapControlIcon('book', '▤')} 반영</button>
            </footer>
        </div>
    `;
    panel.querySelector('[data-action="back"]')?.addEventListener('click', () => renderLocationPanel(location?.id || memory.selectedLocationId));
    panel.querySelector('[data-action="track"]')?.addEventListener('click', () => trackFootstep(footstepId));
    panel.querySelector('[data-action="actions"]')?.addEventListener('click', () => renderFootstepActionPanel(footstepId));
}


function renderFootstepActionPanel(footstepId) {
    if (!isMapOverlayVisible()) return;
    const panel = document.getElementById('mma-side-panel');
    if (!panel) return;
    syncQuestViewButton(false);
    const memory = ensureMemory();
    const profile = memory.footstepProfiles?.[footstepId];
    const footstep = memory.map?.footsteps?.find(fp => fp.id === footstepId);
    if (!profile || !footstep) return;
    panel.innerHTML = `
        <div class="mma-action-panel">
            <header class="mma-place-header">
                <div><span class="mma-place-icon">${mapControlIcon('book')}</span><strong>수첩 반영</strong></div>
                <button aria-label="발자국 상태로 돌아가기" title="발자국 상태로 돌아가기" data-action="back">${mapControlIcon('reply', '↩')}</button>
            </header>
            <p class="mma-panel-note">선택한 인물의 현재 상태, 행동, 생각 정보가 다음 응답부터 반영됩니다. 보류는 롤플에 반영되지 않고 나중에 다시 선택할 수 있도록 남습니다.</p>
            <article class="mma-event-card footstep-manage">
                <div class="mma-event-title"><b>👣 ${escapeHtml(profile.name)}의 현재 상태</b><span>인물</span></div>
                <div class="mma-event-location">📍 ${escapeHtml(profile.currentLocation)}</div>
                <p>${escapeHtml(profile.currentActivity)}</p>
                <p class="mma-event-detail">💭 ${escapeHtml(stripLong(profile.thoughts, 420))}</p>
                <div class="mma-event-actions">
                    ${renderActionButtons('footstep', footstepId)}
                </div>
            </article>
        </div>
    `;
    panel.querySelector('[data-action="back"]')?.addEventListener('click', () => renderFootstepPanel(footstepId));
    panel.querySelectorAll('[data-event-action]').forEach(button => {
        button.addEventListener('click', () => handleManageAction(button.dataset.type, button.dataset.id, button.dataset.eventAction));
    });
}


function isManagedSource(sourceId) {
    const memory = ensureMemory();
    return memory.managedItems.some(item => item.sourceId === sourceId && item.status !== 'ignored');
}

function mergeLocationEvents(oldEvents, newEvents, locationId) {
    const keep = (oldEvents || []).filter(e => e.locationId !== locationId || isManagedSource(`event:${e.id}`) || e.status === 'ignored');
    const keptAtLocation = keep.some(e => e.locationId === locationId && e.status !== 'ignored');
    const fresh = keptAtLocation ? [] : (newEvents || []).slice(0, 1).map((e, i) => ({ ...e, locationId: locationId, id: e.id || `${locationId}-event-${Date.now()}-${i}`, status: e.status || 'available' }));
    return [...keep, ...fresh].slice(0, 14);
}

function mergeLocationFootsteps(oldFootsteps, newFootsteps, locationId) {
    const keep = (oldFootsteps || []).filter(fp => fp.locationId !== locationId);
    const fresh = (newFootsteps || []).map((fp, i) => ({ ...fp, locationId: fp.locationId || locationId, id: fp.id || `${locationId}-foot-${Date.now()}-${i}` }));
    return [...keep, ...fresh].slice(0, FOOTSTEP_LIMIT);
}

function unwrapWholeJsonCodeFence(text) {
    const trimmed = String(text || '').trim();
    // Only remove a Markdown code fence when it wraps the entire response.
    // Plain JSON remains on the original parsing path unchanged.
    const fenced = trimmed.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i);
    return fenced ? fenced[1].trim() : trimmed;
}

function parseJson(text, label = '') {
    const raw = String(text || '');
    if (label) pushDebugLog(`${label}.parse.start`, `JSON 파싱 시작: ${raw.length}자`);
    if (!raw.trim()) {
        if (label) pushDebugLog(`${label}.parse.fail`, '응답이 비어 있습니다.');
        return null;
    }

    const candidate = unwrapWholeJsonCodeFence(raw);
    const unwrappedFence = candidate !== raw.trim();

    try {
        const parsed = JSON.parse(candidate);
        if (label) pushDebugLog(
            `${label}.parse.success`,
            unwrappedFence ? 'JSON 코드블록을 벗긴 뒤 파싱 성공' : '원본 응답 JSON 파싱 성공'
        );
        return parsed;
    } catch (firstError) {
        // Only scan outside JSON strings and provider reasoning. Never
        // salvage nested fields from a truncated response or guess between objects.
        let found = null, ambiguous = false;
        const start = /<think(?:ing)?>|[\[{]/gi;
        for (let hit; (hit = start.exec(candidate));) {
            if (hit[0][0] === '<') {
                const close = hit[0].length === 7 ? /<\/think>/ig : /<\/thinking>/ig;
                close.lastIndex = start.lastIndex;
                if (!close.test(candidate)) return null;
                start.lastIndex = close.lastIndex;
                continue;
            }
            let depth = 1, quoted = false, i = start.lastIndex;
            for (; depth && i < candidate.length; i++) {
                const ch = candidate[i];
                if (quoted && ch === '\\') i++;
                else if (ch === '"') quoted = !quoted;
                else if (!quoted && (ch === '{' || ch === '[')) depth++;
                else if (!quoted && (ch === '}' || ch === ']')) depth--;
            }
            if (depth) return null;
            start.lastIndex = i;
            const part = candidate.slice(hit.index, i);
            if (hit[0] === '[') {
                if (/^\[\s*[\[{]/.test(part)) return null;
                continue;
            }
            if (!/^\{\s*["}]/.test(part)) continue;
            if (found) { ambiguous = true; break; }
            found = part;
        }
        const match = !ambiguous && found ? [found] : null;
        if (!match) {
            const startsAsJson = /^\s*(?:```(?:json)?[ \t]*\r?\n)?\{/.test(raw);
            if (label) pushDebugLog(
                `${label}.parse.fail`,
                startsAsJson
                    ? '완전한 JSON 객체를 찾지 못했습니다. 모델 응답이 중간에 끊겼을 수 있습니다.'
                    : 'JSON 객체 영역을 찾지 못했습니다.',
                {
                    error: serializeForDebug(firstError),
                    length: raw.length,
                    codeFence: /^\s*```(?:json)?(?:[ \t]*\r?\n|\s*$)/i.test(raw),
                    looksIncomplete: startsAsJson,
                }
            );
            return null;
        }
        try {
            const parsed = JSON.parse(match[0]);
            if (label) pushDebugLog(`${label}.parse.success`, '본문 중 JSON 객체 추출 파싱 성공');
            return parsed;
        } catch (secondError) {
            if (label) pushDebugLog(`${label}.parse.fail`, 'JSON 추출 파싱 실패', {
                firstError: serializeForDebug(firstError),
                secondError: serializeForDebug(secondError),
                length: raw.length,
                codeFence: /^\s*```(?:json)?(?:[ \t]*\r?\n|\s*$)/i.test(raw),
            });
            return null;
        }
    }
}

function fallbackMap() {
    const userName = getCurrentUserName();
    const charName = getCurrentCharacterName();
    const theme = getThemeConfig();
    return {
        mapTitle: theme.shortLabel,
        regionName: '현재 장면 주변',
        worldSummary: '모델 응답이 흐릿해 기본 지도를 임시로 펼쳤다.',
        timeHint: '현재 장면 기준',
        currentLocationId: 'current-scene',
        locations: [
            {
                id: 'current-scene',
                name: '현재 장소',
                icon: '📍',
                situation: `${userName}와 ${charName}가 있는 현재 장소가 양피지 중앙에 떠오른다. 주변의 자세한 구조는 흐릿하지만, 두 사람의 발자국은 또렷하게 서로 가까운 곳에 멈춰 있다. 근처에는 이 장면을 지켜보는 듯한 희미한 발자국 몇 개가 천천히 번진다. 아직 세계관을 완전히 읽지 못해 넓은 구역은 드러나지 않았지만, 현재 장면과 이어진 통로 하나가 지도 가장자리에서 흔들리고 있다. 전체 새로고침을 누르면 현재 롤플 맥락을 다시 읽어 더 정확한 지도를 그릴 수 있다.`,
                details: '현재 장소만 임시로 표시된 상태다.',
                present: [userName, charName, '가까운 주변 인물들'],
                clues: ['잉크가 아직 주변 지형을 완전히 그리지 못했다.'],
                eventIds: [],
                injectionText: `Use the current location as a living map observation. ${userName} and ${charName} remain at the center of the scene, while nearby footsteps and half-revealed paths suggest that the area around them may contain people or minor disturbances worth noticing. Do not mention the map UI.`,
            },
            {
                id: 'nearby-passage',
                name: '가까운 통로',
                icon: '🕯️',
                situation: '현재 장소와 이어진 통로가 희미하게 나타난다. 누군가 지나간 듯한 잉크 자국이 바닥을 따라 끊겼다가 다시 이어진다. 이 통로는 복도일 수도 있고, 골목이나 정원길, 혹은 비밀문 뒤의 좁은 길일 수도 있다. 발자국 하나는 잠깐 멈췄다가 현재 장소 반대편으로 사라진다. 이곳은 장면을 다른 방향으로 옮기기에 적당한 길목처럼 보인다.',
                details: '구체적인 세계관 정보를 더 읽으면 이 통로는 현재 설정에 맞는 실제 장소로 바뀔 수 있다.',
                present: ['지나가는 인물', '이름이 흐릿한 발자국'],
                clues: ['발자국 하나가 잠시 멈췄다가 사라진다.'],
                eventIds: ['unknown-trail'],
                injectionText: 'Use the nearby passage as a subtle roleplay hook. A partially visible trail suggests someone has recently passed through or paused there, giving the current scene a natural direction to move without forcing the user to act.',
            },
        ],
        footsteps: [
            { id: 'user-foot', label: userName, locationId: 'current-scene', status: '현재 장면에 머무름', visibleName: true },
            { id: 'char-foot', label: charName, locationId: 'current-scene', status: '현재 장면에 머무름', visibleName: true },
            { id: 'passerby-foot', label: '지나가는 인물', locationId: 'nearby-passage', status: '통로를 따라 이동 중', visibleName: true },
        ],
        events: [
            {
                id: 'unknown-trail',
                title: '멈춘 발자국',
                locationId: 'nearby-passage',
                summary: '가까운 통로에 한 발자국이 잠깐 멈춰 있었다. 누군가 기다렸거나, 안쪽을 살피고 지나간 흔적처럼 보인다.',
                details: '아직 롤플에 반영되지 않은 지도상의 관찰이다.',
                severity: '수상함',
                status: 'available',
                injectionText: 'A set of footsteps briefly stopped in the nearby passage, suggesting that someone may have waited, listened, or watched before moving on.',
            },
        ],
    };
}

function mapUserErrorMessage(error, renderFailurePanel = true) {
    const message = String(error?.message || error || '');
    const status = Number(error?.status ?? error?.statusCode ?? error?.response?.status ??
        message.match(/\bHTTP\s+([45]\d{2})\b/i)?.[1] ??
        message.match(/^(?:Map notebook request failed|Map notebook read failed) \(([45]\d{2})(?:,|\))/)?.[1]);
    if (status === 403 || /403|Forbidden|permission|권한/i.test(message)) {
        return localizeMapUiText('연결 프로필 권한을 확인해 주세요.');
    }
    const profile = message.match(/^선택한 확장 전용 프로필을 찾을 수 없습니다: (.*)$/s);
    if (profile) return mapUiFormat('profileNotFound', profile[1]);
    const timeout = message.match(/^Connection profile request timed out after (\d+)ms$/);
    if (timeout) return mapUiFormat('requestTimeout', timeout[1]);
    const known = [
        'API 연결이 불안정합니다.',
        'SillyTavern 로어북 활성화 기능을 사용할 수 없어 별도 프로필 요청을 중단했습니다.',
        'ConnectionManagerRequestService를 찾지 못해 확장 전용 프로필 요청을 보낼 수 없습니다.',
        '주변 발견을 연결할 지도 정보가 없습니다.',
        '사용할 수 있는 구체적인 발견을 읽지 못했습니다.',
        '인물 상태를 저장하지 못했습니다.',
    ];
    if (known.includes(message)) return localizeMapUiText(message);
    if (Number.isInteger(status) && status >= 400 && status <= 599) return mapUiFormat('httpError', status);
    if (/empty|비어|응답 없음|no message generated/i.test(message)) {
        return localizeMapUiText('모델 응답이 비어 있습니다.');
    }
    if (/JSON|형식|parse|파싱|읽지 못/i.test(message)) {
        return localizeMapUiText(renderFailurePanel
            ? '모델 응답을 지도 형식으로 읽지 못했습니다.'
            : '모델 응답 형식을 읽지 못했습니다.');
    }
    return localizeMapUiText('예기치 않은 오류가 발생했습니다. 디버그 로그를 확인해 주세요.');
}

async function withLoader(message, fn, options = {}) {
    let handle = null;
    const epoch = lifecycleEpoch;
    const signature = getStableChatSignature();
    const metadata = safeContext()?.chatMetadata;
    const current = () => lifecycleEnabled && epoch === lifecycleEpoch && signature === getStableChatSignature() && metadata === safeContext()?.chatMetadata;
    pushDebugLog('loader.start', message);
    try {
        const ctx = stContext();
        if (ctx.loader?.show) {
            handle = ctx.loader.show({ message: localizeMapUiText(message), title: getThemeConfig().loaderTitle, blocking: false, toastMode: 'static' });
            if (handle?.hide) activeMapLoaders.add(handle);
        } else {
            // Never cover the map in the fallback path. Browsing the current
            // map, notebook, and existing footstep information stays available.
            toast(message, 'info');
        }
        await fn();
    } catch (error) {
        if (!current() || isMapGenerationCancelledError(error)) {
            pushDebugLog('loader.cancelled', '지도 생성 작업이 취소되어 화면을 바꾸지 않았습니다.', {
                message: String(error?.message || error || ''),
            });
            return;
        }
        console.error('[MarauderMap]', error);
        pushDebugLog('loader.error', String(error?.message || error || ''), error);
        const userMessage = mapUserErrorMessage(error, options.renderFailurePanel !== false);
        toast(`${localizeMapUiText(options.errorTitle || '지도 생성 실패')}:\n${userMessage}`, 'error');
        // A failed background task must not replace an already usable map or
        // whatever panel the user chose to browse while it was running.
        let hasExistingMap = false;
        try { hasExistingMap = isValidMapData(ensureMemory().map); } catch { /* noop */ }
        if (options.renderFailurePanel !== false && isMapOverlayVisible() && !hasExistingMap) {
            renderFailurePanel('지도 생성 실패', userMessage);
        }
    } finally {
        pushDebugLog('loader.end', message);
        if (handle && activeMapLoaders.delete(handle)) {
            try { await handle.hide(); } catch { /* noop */ }
        }
    }
}

function showBonbonToast(message, type = 'info') {
    if (!isBonbonTheme()) return false;
    const layer = document.getElementById('mma-map-toast-layer');
    if (!layer) return false;
    const safeType = ['success', 'warning', 'error', 'info'].includes(type) ? type : 'info';
    const item = document.createElement('div');
    item.className = `mma-map-toast mma-map-toast-bonbon mma-map-toast-${safeType} ${safeType}`;
    item.setAttribute('role', safeType === 'error' ? 'alert' : 'status');
    item.textContent = String(message || '');
    layer.appendChild(item);
    while (layer.children.length > 3) layer.children[0]?.remove();
    requestAnimationFrame(() => item.classList.add('mma-map-toast-visible'));
    const visibleMs = safeType === 'error' ? 4800 : 3000;
    setTimeout(() => {
        item.classList.remove('mma-map-toast-visible');
        setTimeout(() => item.remove(), 220);
    }, visibleMs);
    return true;
}

function toast(message, type = 'info') {
    try {
        message = localizeMapUiText(String(message || ''));
        if (showBonbonToast(message, type)) return;
        const ctx = stContext();
        if (ctx.toastr?.[type]) ctx.toastr[type](message);
        else if (globalThis.toastr?.[type]) globalThis.toastr[type](message);
        else { /* console fallback intentionally muted */ }
    } catch {
        /* console fallback intentionally muted */
    }
}

function getViewportHeight() {
    return Math.max(320, window.visualViewport?.height || window.innerHeight || document.documentElement.clientHeight || 720);
}

function rememberMapCanvasBaseHeight(canvas, rect = null) {
    const stored = Number(canvas.dataset.mmaResizeBaseHeight || 0);
    if (stored > 0) return stored;
    const current = Math.round((rect || canvas.getBoundingClientRect()).height || 0);
    if (current > 0) canvas.dataset.mmaResizeBaseHeight = String(current);
    return Number(canvas.dataset.mmaResizeBaseHeight || current || 320);
}

function resetMapCanvasHeight(canvas) {
    canvas.style.removeProperty('height');
    canvas.style.removeProperty('min-height');
    canvas.style.removeProperty('max-height');
    canvas.style.removeProperty('aspect-ratio');
    delete canvas.dataset.mmaUserResized;
    document.getElementById('mma-window')?.classList.remove('mma-map-expanded');
}

function applyMapCanvasHeight(canvas, height, maxHeight = null, minHeight = null) {
    const rounded = Math.round(height);
    const base = Math.round(minHeight || rememberMapCanvasBaseHeight(canvas));
    if (rounded <= base + 1) {
        resetMapCanvasHeight(canvas);
        return;
    }

    const value = `${rounded}px`;
    for (const [property, next] of [
        ['height', value], ['min-height', value],
        ['max-height', maxHeight ? `${Math.round(maxHeight)}px` : 'none'], ['aspect-ratio', 'auto'],
    ]) {
        if (canvas.style.getPropertyValue(property) !== next || canvas.style.getPropertyPriority(property) !== 'important') {
            canvas.style.setProperty(property, next, 'important');
        }
    }
    if (canvas.dataset.mmaUserResized !== 'true') canvas.dataset.mmaUserResized = 'true';
    const windowEl = document.getElementById('mma-window');
    if (windowEl && !windowEl.classList.contains('mma-map-expanded')) windowEl.classList.add('mma-map-expanded');
}

function beginMapResize(event) {
    const canvas = document.getElementById('mma-map-canvas');
    if (!canvas || mapResizeState || event.isPrimary === false) return;
    event.preventDefault();
    event.stopPropagation();

    const rect = canvas.getBoundingClientRect();
    const viewportHeight = getViewportHeight();
    const minHeight = rememberMapCanvasBaseHeight(canvas, rect);
    const viewportLimitedMax = Math.round(viewportHeight - rect.top - 18);
    const maxHeight = Math.max(minHeight + 120, viewportLimitedMax);

    mapResizeState = {
        pointerId: event.pointerId,
        startY: event.clientY,
        startHeight: rect.height,
        minHeight,
        maxHeight,
        canvas,
    };

    canvas.classList.add('mma-map-resizing');
    document.addEventListener('pointermove', moveMapResize, { passive: false });
    document.addEventListener('pointerup', endMapResize, { passive: false });
    document.addEventListener('pointercancel', endMapResize, { passive: false });
    try { event.currentTarget?.setPointerCapture?.(event.pointerId); } catch { /* noop */ }
    pushDebugLog('map.resize.start', '지도판 세로 크기 조절 시작', {
        minHeight,
        startHeight: Math.round(rect.height),
        maxHeight,
    });
}

function moveMapResize(event) {
    if (!mapResizeState || event.pointerId !== mapResizeState.pointerId) return;
    event.preventDefault();
    const canvas = mapResizeState.canvas || document.getElementById('mma-map-canvas');
    if (!canvas) return;
    const deltaY = event.clientY - mapResizeState.startY;
    const nextHeight = Math.round(
        Math.min(mapResizeState.maxHeight, Math.max(mapResizeState.minHeight, mapResizeState.startHeight + deltaY))
    );
    applyMapCanvasHeight(canvas, nextHeight, mapResizeState.maxHeight, mapResizeState.minHeight);
}

function endMapResize(event) {
    if (!mapResizeState || (event && event.pointerId !== mapResizeState.pointerId)) return;
    const canvas = mapResizeState.canvas || document.getElementById('mma-map-canvas');
    try { event?.currentTarget?.releasePointerCapture?.(mapResizeState.pointerId); } catch { /* noop */ }
    document.removeEventListener('pointermove', moveMapResize);
    document.removeEventListener('pointerup', endMapResize);
    document.removeEventListener('pointercancel', endMapResize);
    pushDebugLog('map.resize.end', '지도판 세로 크기 조절 종료', {
        height: Math.round(canvas?.getBoundingClientRect?.().height || 0),
        minHeight: mapResizeState.minHeight,
        maxHeight: mapResizeState.maxHeight,
    });
    canvas?.classList.remove('mma-map-resizing');
    mapResizeState = null;
    if (canvas && isMapOverlayVisible()) queueMapMarkerLayout(canvas);
}

function wireMapResizeHandle(root = document) {
    const handle = root.querySelector?.('#mma-map-resize-handle');
    if (!handle || handle.dataset.mmaResizeBound === 'true') return;
    handle.dataset.mmaResizeBound = 'true';
    handle.addEventListener('pointerdown', beginMapResize, { passive: false });
}

function createRoot() {
    if (document.getElementById(EXTENSION_ROOT_ID)) return;

    const root = document.createElement('div');
    root.id = EXTENSION_ROOT_ID;
    root.innerHTML = `
        <div id="mma-overlay" class="mma-hidden" aria-hidden="true">
            <div id="mma-window" role="dialog" aria-label="Map / S.H.I.E.L.D. Field Locator / Bonbon Board">
                <div id="mma-busy" class="mma-hidden"><span class="mma-spinner"></span><span id="mma-busy-text">지도 확인 중...</span><button type="button" id="mma-storage-close" class="mma-managed-button">닫기</button></div>
                <div id="mma-content"></div>
            </div>
        </div>
        <div id="mma-map-toast-layer" class="mma-map-toast-layer" aria-live="polite" aria-atomic="false"></div>
    `;
    document.body.appendChild(root);
    setupOverlayDebugObserver();
    pushDebugLog('root.created', '확장 루트를 생성했습니다.');
    applyFontScale();
    applyThemeClass();

    root.querySelector('#mma-storage-close')?.addEventListener('click', () => closeMap('storage-close'));
    document.getElementById('mma-overlay')?.addEventListener('click', (event) => {
        if (event.target.id === 'mma-overlay') closeMap('overlay-click');
    });
}

async function openMap() {
    if (!lifecycleEnabled) return;
    const epoch = lifecycleEpoch;
    const signature = getStableChatSignature();
    const metadata = safeContext()?.chatMetadata;
    const request = {};
    let overlay;
    const current = () => lifecycleEnabled && epoch === lifecycleEpoch && signature === getStableChatSignature()
        && metadata === safeContext()?.chatMetadata && overlay?.isConnected && overlay._mmaOpenRequest === request
        && !overlay.classList.contains('mma-hidden');
    const finishPreparation = () => {
        if (!current()) return;
        overlay.classList.remove('mma-storage-preparing');
        const content = document.getElementById('mma-content');
        if (content) content.inert = false;
        setBusy(false);
    };
    try {
        setupDebugHooks();
        pushDebugLog('openMap.start', '지도를 여는 중입니다.');
        if (!isContextReady()) {
            pushDebugLog('openMap.notReady', 'SillyTavern context is not ready yet.');
            console.warn('[MarauderMap] SillyTavern context is not ready yet.');
            return;
        }
        getSettings();
        createRoot();
        if (!document.body.classList.contains('mma-control-font-ready')) void loadMapControlFont();
        observeMapUiLocale(document.getElementById(EXTENSION_ROOT_ID));
        applyFontScale();
        applyThemeClass();
        overlay = document.getElementById('mma-overlay');
        if (!overlay || overlay._mmaOpenRequest) return;
        overlay._mmaOpenRequest = request;
        overlay.classList.remove('mma-hidden');
        overlay.setAttribute('aria-hidden', 'false');
        overlay.classList.add('mma-storage-preparing');
        const content = document.getElementById('mma-content');
        if (content) content.inert = true;
        startMarauderSerifProtection();
        setBusy(true, '공용 수첩 저장소 확인 중...');
        await ensureNotebookStorage(getCurrentCharacterKey());
        if (!current()) return;
        finishPreparation();
        const memory = ensureMemory();
        pushDebugLog('openMap.visible', '지도 오버레이를 표시했습니다.', {
            theme: getThemeKey(),
            notebookKey: memory.sharedNotebookKey || getCurrentCharacterKey(),
            hasMap: isValidMapData(memory.map),
        });
        if (isValidMapData(memory.map)) renderMapView();
        else renderSpellScreen();
    } catch (error) {
        pushDebugLog('openMap.error', '지도 열기 실패', error);
        console.error('[MarauderMap] openMap failed:', error);
        if (current()) {
            finishPreparation();
            renderFailurePanel('공용 수첩 저장소 오류', '공용 수첩 파일을 확인하지 못했습니다. 지도 데이터는 삭제되지 않았습니다.');
        }
    } finally {
        if (overlay?._mmaOpenRequest === request) delete overlay._mmaOpenRequest;
    }
}

function closeMap(reason = 'manual') {
    // Closing only hides the overlay. A requested map keeps generating in the
    // background and will be saved for the user to open after it completes.
    activeMapConfirmation?.();
    if (mapResizeState) endMapResize();
    const overlay = document.getElementById('mma-overlay');
    if (overlay) {
        delete overlay._mmaOpenRequest;
        overlay.classList.remove('mma-storage-preparing');
    }
    const content = document.getElementById('mma-content');
    if (content) content.inert = false;
    const generationContinues = Boolean(activeMapGeneration);
    pushDebugLog('closeMap', `지도 오버레이를 닫습니다: ${reason}`, {
        exists: Boolean(overlay),
        wasHidden: overlay?.classList?.contains('mma-hidden') ?? null,
        generationContinues,
    });
    overlay?.classList.add('mma-hidden');
    overlay?.setAttribute('aria-hidden', 'true');
    stopMarauderSerifProtection();
    const root = document.getElementById(EXTENSION_ROOT_ID);
    mapLocaleObservers.get(root)?.disconnect();
    mapLocaleObservers.delete(root);
    if (generationContinues) toast('지도는 백그라운드에서 계속 생성 중입니다.', 'info');
}

function setBusy(isBusy, text = '') {
    if (!isMapOverlayVisible()) return;
    const busy = document.getElementById('mma-busy');
    const label = document.getElementById('mma-busy-text');
    if (!busy) return;
    busy.classList.toggle('mma-hidden', !isBusy);
    if (label && text) label.textContent = localizeMapUiText(text);
}

function renderSpellScreen() {
    if (!isMapOverlayVisible()) return;
    pushDebugLog('render.spell.start', '활성화 화면을 렌더링합니다.');
    const content = document.getElementById('mma-content');
    if (!content) {
        pushDebugLog('render.spell.missingContent', 'mma-content를 찾지 못했습니다.');
        return;
    }
    const memory = ensureMemory();
    const theme = getThemeConfig();
    const discoveryUi = getDiscoveryUiConfig();
    const modern = isModernTheme();
    const bonbon = isBonbonTheme();
    const around = theme.key === 'around';
    applyThemeClass();
    const activationNotice = modern ? `
                <div class="mma-tracker-warning" aria-label="내부 위치 신호망 접근 통지">
                    <div class="mma-warning-title">내부 위협 경계 // 위치 신호망 접근</div>
                    <p class="mma-warning-copy">현재 내부 위협 경계가 유지되고 있습니다. 위치 신호망에 접속하기 전, 단말은 접속자의 요원 신원과 임무 권한을 복수의 보안 기록과 교차 확인합니다.</p>
                    <p class="mma-warning-copy">접속이 승인되면 현재 작전 구역의 인물 신호, 최근 이동 경로, 장소별 활동과 주변의 비정상 신호를 수집·교차 분석합니다. 위치는 신호 강도와 마지막 확인 시각에 따라 추정값으로 표시될 수 있습니다.</p>
                    <p class="mma-warning-copy">본 세션의 조회 대상, 접속 시각, 기록 복제 및 외부 전송 내역은 독립 감사 로그에 남으며 현장 단말에서 수정하거나 삭제할 수 없습니다.</p>
                    <p class="mma-warning-copy">승인되지 않은 접근, 신원 위조, 로그 변조 또는 임무 범위를 벗어난 추적은 단말 격리와 즉시 보안 조사의 사유가 됩니다.</p>
                    <p class="mma-warning-question">요원 신원을 재확인하고 현장 위치 신호망을 개방하시겠습니까?</p>
                </div>` : '';
    const activateText = bonbon
        ? (memory.map ? '봉봉보드 이어하기' : '봉봉보드 시작하기')
        : modern
            ? (memory.map ? '보안 인증 후 기록 복원' : theme.activateText)
            : theme.activateText;
    const activationButton = `
                <button id="mma-spell-button" class="mma-spell-button" type="button">
                    <span>${escapeHtml(activateText)}</span>
                </button>`;
    const bonbonCover = bonbon ? `
                <div class="mma-bonbon-box-cover" aria-label="Bonbon Board 게임 상자 표지">
                    <div class="mma-bonbon-cover-pieces" aria-hidden="true">
                        <span class="mma-bonbon-cover-piece mma-bonbon-cover-piece-die">⚄</span>
                        <span class="mma-bonbon-cover-piece mma-bonbon-cover-piece-key-card">${escapeHtml(discoveryUi.icon)}</span>
                        <span class="mma-bonbon-cover-piece mma-bonbon-cover-piece-pawn"></span>
                        <span class="mma-bonbon-cover-piece mma-bonbon-cover-piece-tile"></span>
                    </div>
                    <div class="mma-bonbon-cover-title">BONBON BOARD<span class="mma-bonbon-cover-title-die" aria-hidden="true">🎲</span></div>
                    <span class="mma-bonbon-cover-side-label">전체 이용가 · 주사위 보드게임</span>
                    <p class="mma-bonbon-cover-copy">상자를 열면 게임이 시작됩니다.</p>
                    <p class="mma-bonbon-cover-copy">주사위를 굴려 이야기를 확장해 보세요.</p>
                    <div class="mma-bonbon-cover-meta"><span>1인 이상</span><b aria-hidden="true">·</b><span>제한 시간 없음</span><b aria-hidden="true">·</b><span>정해진 경로 없음</span></div>
                    ${activationButton}
                </div>` : '';
    const readyHint = modern
        ? (memory.map
            ? '접근 승인 후 보관된 작전 구역 기록과 마지막 위치 신호를 복원합니다.'
            : '접근 승인 후 현재 작전 구역의 인물 신호와 이동 경로를 스캔합니다.')
        : bonbon
            ? ''
            : `${theme.readyHint} ${memory.map ? '저장된 지도 메모리를 다시 펼칩니다.' : '현재 장면을 읽어 새 지도를 만듭니다.'}`;
    content.innerHTML = `
        <section class="mma-spell-screen">
            <div class="mma-spell-top">
                <div class="mma-brand">${escapeHtml(theme.shortLabel)}</div>
                <div class="mma-spell-actions">
                    ${!bonbon && hasPreviousMapSnapshot(memory) ? `<button class="mma-managed-button mma-restore-previous-button" data-action="restore-previous-map" title="${modern ? '직전 위치 신호 기록 복원' : '이전 지도 불러오기'}" aria-label="${modern ? '직전 위치 신호 기록 복원' : '이전 지도 불러오기'}">${mapControlIcon('reply', '↩')}</button>` : ''}
                    <button class="mma-managed-button mma-close-button" data-action="close" aria-label="${bonbon ? '게임 상자 닫기' : '닫기'}" title="${bonbon ? '게임 상자 닫기' : '닫기'}">${escapeHtml(theme.closeText)}</button>
                </div>
            </div>
            <div class="mma-parchment-center ${modern ? 'mma-tracker-center' : ''} ${bonbon ? 'mma-bonbon-center' : ''}">
                ${bonbon || around ? '' : `<div class="mma-blank-note">${escapeHtml(theme.idleNote)}</div>`}
                ${around ? `<span class="mma-around-start-pin" aria-hidden="true">${mapControlIcon('location-dot', '⌖')}</span>` : ''}
                ${activationNotice}
                ${bonbonCover}
                ${bonbon ? '' : activationButton}
                ${readyHint ? `<p class="mma-spell-hint">${escapeHtml(readyHint)}</p>` : ''}
            </div>
        </section>
    `;
    content.querySelector('[data-action="close"]')?.addEventListener('click', () => closeMap('close-button'));
    content.querySelector('[data-action="restore-previous-map"]')?.addEventListener('click', () => restorePreviousMap());
    wireSpellButton();
    refreshMapGenerationControls();
    pushDebugLog('render.spell.success', '활성화 화면 렌더링 완료');
}

function wireSpellButton() {
    const button = document.getElementById('mma-spell-button');
    if (!button) return;
    if (activeMapGeneration) {
        button.disabled = true;
        button.classList.add('mma-casting');
        const pendingLabel = button.querySelector('span');
        if (pendingLabel) pendingLabel.textContent = getThemeConfig().castingText;
    }

    const activate = async (event) => {
        event?.preventDefault?.();
        if (spellCasting || button.disabled) return;
        const cast = {};
        spellCasting = cast;
        button.disabled = true;
        button.classList.add('mma-casting');
        const label = button.querySelector('span');
        const theme = getThemeConfig();
        // Marauder's Map keeps its spell visible while the separate loader carries
        // the progress wording. The subtle ink-soak animation is enough feedback.
        if (label && !isMarauderTheme()) label.textContent = theme.castingText;
        try {
            const memory = ensureMemory();
            if (memory.map) renderMapView();
            else await generateMap(false);
            // The generation function owns its verified success notification.
        } finally {
            if (spellCasting !== cast) return;
            spellCasting = false;
            const current = isMapOverlayVisible() ? document.getElementById('mma-spell-button') : null;
            if (current) {
                current.disabled = false;
                current.classList.remove('mma-casting');
                const currentLabel = current.querySelector('span');
                if (currentLabel) {
                    currentLabel.textContent = isBonbonTheme() && ensureMemory().map
                        ? '봉봉보드 이어하기'
                        : isModernTheme() && ensureMemory().map
                            ? '보안 인증 후 기록 복원'
                            : getThemeConfig().activateText;
                }
            }
        }
    };

    button.addEventListener('click', activate);
    button.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') activate(event);
    });
}

function stopHoldVisual() {
    document.getElementById('mma-spell-button')?.classList.remove('mma-holding');
}

function renderMapView() {
    if (!isMapOverlayVisible()) return;
    pushDebugLog('render.map.start', '지도 화면을 렌더링합니다.');
    const content = document.getElementById('mma-content');
    if (!content) {
        pushDebugLog('render.map.missingContent', 'mma-content를 찾지 못했습니다.');
        return;
    }
    const memory = ensureMemory();
    const map = memory.map;
    const theme = getThemeConfig();
    applyThemeClass();
    if (!map) {
        pushDebugLog('render.map.noMap', '렌더링할 지도 데이터가 없습니다.');
        toast('지도 생성 실패:\n지도 데이터를 읽지 못했습니다.', 'error');
        renderFailurePanel('지도 생성 실패', '지도 데이터를 읽지 못했습니다.');
        return;
    }
    if (!memory.selectedLocationId || !map.locations.some(l => l.id === memory.selectedLocationId)) {
        const previousSelection = memory.selectedLocationId;
        memory.selectedLocationId = map.currentLocationId || map.locations[0]?.id || null;
        // A missing/stale saved selection is a real metadata change. Preserve
        // the original one-time persistence behavior, unlike no-op redraws.
        if (memory.selectedLocationId !== previousSelection) saveMemory(memory);
    }
    const lastChecked = isModernTheme() && memory.generatedAt
        ? `<small class="mma-last-checked" title="${escapeHtml(memory.generatedAt)}">마지막 확인 ${escapeHtml(formatCompactMapTime(memory.generatedAt))}</small>`
        : '';

    content.innerHTML = `
        <section class="mma-map-screen">
            <header class="mma-toolbar">
                <div>
                    <div class="mma-brand small">${escapeHtml(theme.shortLabel)}${isBonbonTheme() ? '<span class="mma-bonbon-title-die" aria-hidden="true">🎲</span>' : ''}</div>
                    <div class="mma-region">${escapeHtml(map.regionName)} <span>${escapeHtml(map.timeHint || '')}</span>${lastChecked}</div>
                </div>
                <div class="mma-world-summary">${escapeHtml(map.worldSummary)}</div>
                <div class="mma-top-right">
                    <button class="mma-managed-button mma-close-button" data-action="close" aria-label="${isBonbonTheme() ? '게임 상자 닫기' : '닫기'}" title="${isBonbonTheme() ? '게임 상자 닫기' : '닫기'}">${escapeHtml(theme.closeText)}</button>
                    <nav class="mma-toolbar-actions" aria-label="지도 버튼">
                        <button aria-label="${isModernTheme() ? '현재 작전 구역 위치 신호 다시 스캔' : '현재 지도를 이어서 갱신'}" title="${isModernTheme() ? '현재 작전 구역 위치 신호 다시 스캔' : '현재 지도를 이어서 갱신'}" data-action="refresh-all">${mapControlIcon('arrows-rotate', '↻')}</button>
                        <button aria-label="새 지도로 처음부터 다시 생성 (수첩은 유지)" title="새 지도로 처음부터 다시 생성 (수첩은 유지)" data-action="refresh-fresh">${mapControlIcon('file-circle-plus', '+')}</button>
                        <button aria-label="${isModernTheme() ? '직전 위치 신호 기록 복원' : '이전 지도 불러오기'}" title="${isModernTheme() ? '직전 위치 신호 기록 복원' : '이전 지도 불러오기'}" data-action="restore-previous-map" ${hasPreviousMapSnapshot(memory) ? '' : 'disabled'}>${mapControlIcon('reply', '↩')}</button>
                        ${visibleTrackedRouteKey ? `<button aria-label="지도에서 동선 숨기기" title="지도에서 동선 숨기기" data-action="clear-route">${mapControlIcon('eye-slash', '×')}</button>` : ''}
                        <button aria-label="검색" title="검색" data-action="recommend">${mapControlIcon('magnifying-glass', '⌕')}</button>
                        <button aria-label="수첩" title="수첩" data-action="notebook">${mapControlIcon('book', '▤')}</button>
                        <button aria-label="지도 메모리 보기" title="지도 메모리 보기" data-action="memory">${mapControlIcon('brain', '▤')}</button>
                        <button type="button" id="mma-map-guide">${mapControlIcon('circle-question', '?')}</button>
                    </nav>
                </div>
            </header>
            <main class="mma-map-layout">
                <div class="mma-map-column">
                    <div class="mma-map-canvas" id="mma-map-canvas"><button id="mma-map-resize-handle" type="button" aria-label="지도판 세로 크기 조절" title="위아래로 드래그해 지도판 크기를 조절합니다."></button></div>
                    <nav class="mma-map-filters" aria-label="지도 표시 옵션">
                        <button type="button" data-action="toggle-people" aria-pressed="${showMapPeople}"><span>인물</span> <span data-count></span></button>
                        <button type="button" data-action="toggle-discoveries" aria-pressed="${showMapDiscoveries}"><span>발견</span> <span data-count></span></button>
                        <button type="button" data-action="all-quests" aria-pressed="false"><span>퀘스트</span> <span data-count></span></button>
                        <button type="button" data-action="map-marker-list" hidden>표식 목록</button>
                        <button type="button" data-action="current-location" aria-label="현재 위치로 돌아가기" title="현재 위치로 돌아가기">${mapControlIcon('location-crosshairs', '⌖')} <span>현재 위치</span></button>
                    </nav>
                </div>
                <aside class="mma-side-panel" id="mma-side-panel"></aside>
            </main>
        </section>
    `;
    content.querySelector('[data-action="close"]')?.addEventListener('click', () => closeMap('close-button'));
    content.querySelector('[data-action="refresh-all"]')?.addEventListener('click', () => generateMap(true));
    const guideButton = content.querySelector('#mma-map-guide');
    if (guideButton) {
        guideButton.setAttribute('aria-label', guideButton.title = /^ko/i.test(getCurrentLocale()) ? '사용 안내' : 'User guide');
        guideButton.onclick = () => openQuickGuide('board');
    }
    content.querySelector('[data-action="refresh-fresh"]')?.addEventListener('click', async () => {
        const accepted = await askMapConfirmation(mapUiFormat('fresh'));
        if (accepted) generateMap(true, { freshStart: true });
    });
    content.querySelector('[data-action="restore-previous-map"]')?.addEventListener('click', () => restorePreviousMap());
    content.querySelector('[data-action="clear-route"]')?.addEventListener('click', clearTrackedRoute);
    content.querySelector('[data-action="recommend"]')?.addEventListener('click', () => { renderRecommendationPanel(); revealMapDetail(); });
    content.querySelector('[data-action="notebook"]')?.addEventListener('click', () => { renderNotebookPanel(); revealMapDetail(); });
    content.querySelector('[data-action="memory"]')?.addEventListener('click', () => { renderMemoryPanel(); revealMapDetail(); });
    content.querySelector('.mma-map-filters')?.addEventListener('click', handleMapFilters);
    renderCanvas(memory);
    selectLocation(memory.selectedLocationId, memory);
    refreshMapGenerationControls();
    pushDebugLog('render.map.success', '지도 화면 렌더링 완료', {
        locations: map.locations?.length || 0,
        footsteps: map.footsteps?.length || 0,
        events: map.events?.length || 0,
        notebookKey: memory.sharedNotebookKey,
    });
}


let showMapPeople = true;
let showMapDiscoveries = true;
const mapMarkerPositions = new WeakMap();
const pendingMapMarkerLayouts = new WeakMap();
const mapMarkerOverflow = new WeakMap();

function syncQuestViewButton(active) {
    document.querySelector('#mma-window [data-action="all-quests"]')?.setAttribute('aria-pressed', String(active));
}

function syncMapDisplayCounts(memory) {
    const filters = document.querySelector('#mma-window .mma-map-filters');
    if (!filters) return;
    const counts = {
        'toggle-people': (memory.map?.footsteps || []).filter(isRenderableMapFootstep).length,
        'toggle-discoveries': (memory.discoveries || []).length,
        'all-quests': (memory.map?.events || []).length,
    };
    for (const [action, count] of Object.entries(counts)) {
        const label = filters.querySelector(`[data-action="${action}"] [data-count]`);
        if (label && label.textContent !== String(count)) label.textContent = String(count);
    }
    const current = memory.map?.currentLocationId;
    const home = filters.querySelector('[data-action="current-location"]');
    if (home) home.disabled = !memory.map?.locations.some(location => location.id === current);
    syncMapMarkerOverflowButton(document.getElementById('mma-map-canvas'));
}

function syncMapMarkerOverflowButton(canvas) {
    const button = document.querySelector('#mma-window [data-action="map-marker-list"]');
    if (!button || !canvas) return;
    const overflow = mapMarkerOverflow.get(canvas) || [];
    button.hidden = !overflow.some(item => item.kind === 'people' ? showMapPeople : showMapDiscoveries);
}

function revealMapDetail() {
    const panel = document.getElementById('mma-side-panel');
    const dialog = document.getElementById('mma-window');
    if (!panel || !dialog || !isMapOverlayVisible()) return;
    const rect = panel.getBoundingClientRect();
    const frame = dialog.getBoundingClientRect();
    if (rect.top >= Math.min(frame.bottom, window.visualViewport?.height || window.innerHeight) - 36) {
        panel.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
}

function wireDirectQuestView(panel, memory) {
    const view = panel.firstElementChild;
    if (!view || view.dataset.mmaQuestActionsBound === 'true') return;
    view.dataset.mmaQuestActionsBound = 'true';
    view.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button || !view.contains(button) || button.disabled) return;
        if (button.dataset.action === 'quest-back') {
            return renderLocationPanel(memory.selectedLocationId);
        }
        if (button.dataset.action === 'quest-location') {
            selectLocation(button.dataset.locationId);
            return revealMapDetail();
        }
        if (button.dataset.type === 'event' && button.dataset.eventAction) {
            return handleManageAction('event', button.dataset.id, button.dataset.eventAction, view);
        }
    });
}

function handleMapFilters(event) {
    const button = event.target.closest('button');
    if (!button || !event.currentTarget.contains(button) || button.disabled) return;
    const canvas = document.getElementById('mma-map-canvas');
    if (!canvas) return;
    switch (button.dataset.action) {
        case 'toggle-people':
            showMapPeople = !showMapPeople;
            canvas.classList.toggle('mma-hide-people', !showMapPeople);
            button.setAttribute('aria-pressed', String(showMapPeople));
            return syncMapMarkerOverflowButton(canvas);
        case 'toggle-discoveries':
            showMapDiscoveries = !showMapDiscoveries;
            canvas.classList.toggle('mma-hide-discoveries', !showMapDiscoveries);
            button.setAttribute('aria-pressed', String(showMapDiscoveries));
            return syncMapMarkerOverflowButton(canvas);
        case 'current-location': {
            const memory = ensureMemory();
            if (memory.map?.currentLocationId) selectLocation(memory.map.currentLocationId, memory);
            return;
        }
        case 'all-quests': {
            const memory = ensureMemory();
            if (button.getAttribute('aria-pressed') === 'true') return renderLocationPanel(memory.selectedLocationId, memory);
            renderAllQuests(memory);
            return revealMapDetail();
        }
        case 'map-marker-list':
            renderMapMarkerOverflow(canvas);
            return revealMapDetail();
    }
}

function renderMapMarkerOverflow(canvas, page = 0) {
    const panel = document.getElementById('mma-side-panel');
    if (!panel || !isMapOverlayVisible()) return;
    const memory = ensureMemory();
    const overflow = (mapMarkerOverflow.get(canvas) || []).filter(item => item.kind === 'people' ? showMapPeople : showMapDiscoveries);
    const pageSize = 16;
    const pageCount = Math.max(1, Math.ceil(overflow.length / pageSize));
    page = Math.max(0, Math.min(pageCount - 1, page));
    const locations = new Map((memory.map?.locations || []).map(location => [String(location.id), location.name]));
    const people = new Map((memory.map?.footsteps || []).map(item => [String(item.id), item]));
    const discoveries = new Map((memory.discoveries || []).map(item => [String(item.id), item]));
    panel.innerHTML = `
        <section class="mma-marker-list mma-place-card">
            <header class="mma-place-header">
                <strong>표식 목록</strong>
                <button type="button" data-action="back" aria-label="위치 카드로 돌아가기" title="위치 카드로 돌아가기">${mapControlIcon('reply', '↩')}</button>
            </header>
            ${overflow.length ? overflow.slice(page * pageSize, (page + 1) * pageSize).map(item => {
                const entry = (item.kind === 'people' ? people : discoveries).get(item.id);
                if (!entry) return '';
                const label = item.kind === 'people' ? (entry.visibleName ? entry.label : '???') : `${entry.emoji || ''} ${entry.title}`;
                return `<button type="button" class="mma-marker-list-row" data-kind="${item.kind}" data-id="${escapeHtml(item.id)}"><strong data-mma-no-translate>${escapeHtml(label)}</strong><small data-mma-no-translate>${escapeHtml(locations.get(String(entry.locationId)) || entry.locationName || '')}</small></button>`;
            }).join('') : '<p class="mma-empty">표시할 표식이 없습니다.</p>'}
            ${pageCount > 1 ? `<nav class="mma-marker-pages"><button type="button" data-page="${page - 1}" ${page ? '' : 'disabled'}>이전</button><span>${page + 1} / ${pageCount}</span><button type="button" data-page="${page + 1}" ${page + 1 < pageCount ? '' : 'disabled'}>다음</button></nav>` : ''}
        </section>`;
    syncQuestViewButton(false);
    panel.querySelector('[data-action="back"]')?.addEventListener('click', () => renderLocationPanel(memory.selectedLocationId, memory));
    panel.querySelectorAll('[data-kind]').forEach(button => button.addEventListener('click', () => {
        if (button.dataset.kind === 'people') handleFootstepClick(button.dataset.id);
        else renderDiscoveryPanel(button.dataset.id);
    }));
    panel.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => renderMapMarkerOverflow(canvas, Number(button.dataset.page))));
}

function chooseMapMarkerPosition(preferred, size, occupied, width, height) {
    const halfWidth = size.halfWidth, halfHeight = size.halfHeight;
    const left = 5 + halfWidth, right = width - 5 - halfWidth;
    const top = 5 + halfHeight, bottom = height - 5 - halfHeight;
    if (left > right || top > bottom) return null;
    const x = Math.max(left, Math.min(right, preferred.x));
    const y = Math.max(top, Math.min(bottom, preferred.y));
    const fits = (px, py) => px >= left && px <= right && py >= top && py <= bottom
        && !occupied.some(other => Math.abs(px - other.x) < halfWidth + other.halfWidth
            && Math.abs(py - other.y) < halfHeight + other.halfHeight);
    if (fits(x, y)) return {x,y};
    let best = null, distance = Infinity;
    const consider = (px, py) => {
        const d = (px-x)**2 + (py-y)**2;
        if (d < distance && fits(px,py)) { best = {x:px,y:py}; distance = d; }
    };
    // Local edge candidates first; organic baseline anchors remain the preferred positions.
    const xs = [x,left,right], ys = [y,top,bottom];
    for (const other of occupied) {
        xs.push(other.x - other.halfWidth - halfWidth, other.x + other.halfWidth + halfWidth);
        ys.push(other.y - other.halfHeight - halfHeight, other.y + other.halfHeight + halfHeight);
    }
    for (const px of xs) for (const py of ys) consider(px,py);
    // Bounded coarse search finds gaps missed by the edges without a layout read.
    if (!best) {
        const step = Math.max(8, Math.min(width,height)/40);
        for (let px=left; px<=right; px+=step) for(let py=top; py<=bottom; py+=step) consider(px,py);
    }
    return best;
}

function queueMapMarkerLayout(canvas, force = false) {
    if (!canvas?.isConnected) return;
    const pending = pendingMapMarkerLayouts.get(canvas);
    if (pending) { pending.force ||= force; return; }
    const job = {force};
    pendingMapMarkerLayouts.set(canvas, job);
    requestAnimationFrame(() => {
        pendingMapMarkerLayouts.delete(canvas);
        if (!canvas.isConnected || !isMapOverlayVisible() || mapResizeState) return;
        layoutMapMarkers(canvas);
    });
}

function layoutMapMarkers(canvas) {
    // Only map open, marker content changes, font settings and completed resize call this.
    // Keep the original location topology, and move markers by the least amount that fits.
    const places = [...canvas.querySelectorAll(':scope > .mma-node')];
    const extras = [...canvas.querySelectorAll(':scope > .mma-footstep, :scope > .mma-discovery-marker')];
    if (!places.length) return;
    canvas.classList.add('mma-marker-measuring');
    if (canvas.dataset.mmaUserResized !== 'true') {
        canvas.removeAttribute('data-mma-fit-height');
        canvas.style.removeProperty('--mma-fit-height');
    }
    // Limit the expensive placement search for pathological legacy data. Ordinary
    // maps retain each marker individually. The overflow list retains every entry.
    const activeExtras = extras.slice(0, 40);
    let plan, overflow;
    for (let attempt = 0; attempt < 8; attempt++) {
        const frame = canvas.getBoundingClientRect();
        const width = canvas.clientWidth, height = canvas.clientHeight;
        if (!width || !height) break;
        const controls = [...canvas.querySelectorAll('.mma-map-discovery-trigger, #mma-map-resize-handle, .mma-tracked-route-legend')].map(node => node.getBoundingClientRect()).filter(rect => rect.width && rect.height);
        const occupied = controls.map(rect => ({x:rect.left - frame.left - canvas.clientLeft + rect.width/2, y:rect.top - frame.top - canvas.clientTop + rect.height/2, halfWidth:rect.width/2+3, halfHeight:rect.height/2+3}));
        const preferred = getNodePositions(places.length);
        const measure = node => {
            const rect = node.getBoundingClientRect();
            return {halfWidth:rect.width/2+3, halfHeight:rect.height/2+3};
        };
        plan = [];
        overflow = [];
        const anchors = new Map();
        let missingPlaces = false;
        for (const [index,node] of places.entries()) {
            const size = measure(node);
            const anchor = preferred[index] || {x:50,y:50};
            const point = chooseMapMarkerPosition({x:anchor.x*width/100,y:anchor.y*height/100},size,occupied,width,height);
            if (!point) { missingPlaces = true; break; }
            anchors.set(node.dataset.id, point);
            occupied.push({...point,...size});
            plan.push({node,point});
        }
        if (!missingPlaces) {
            for (const node of activeExtras) {
                const size = measure(node);
                const anchor = anchors.get(node.dataset.locationId);
                const preferred = {
                    x: Number(node.dataset.mmaPreferredX || 50)*width/100,
                    y: Number(node.dataset.mmaPreferredY || 50)*height/100,
                };
                const point = chooseMapMarkerPosition(anchor ? {x:preferred.x*.7+anchor.x*.3,y:preferred.y*.7+anchor.y*.3} : preferred,size,occupied,width,height);
                if (point) { occupied.push({...point,...size}); plan.push({node,point}); }
                else overflow.push(node);
            }
        }
        if (!missingPlaces && (!overflow.length || attempt === 7 || canvas.dataset.mmaUserResized === 'true')) {
            overflow.push(...extras.slice(activeExtras.length));
            const placed = new Set(plan.map(item=>item.node));
            for (const node of [...places,...extras]) node.classList.toggle('mma-marker-unplaced', !placed.has(node));
            for (const {node,point} of plan) {
                node.style.left = `${point.x/width*100}%`;
                node.style.top = `${point.y/height*100}%`;
            }
            const positions = places.map(node => ({x:parseFloat(node.style.left),y:parseFloat(node.style.top)}));
            mapMarkerPositions.set(canvas,positions);
            mapMarkerOverflow.set(canvas, overflow.map(node => ({kind:node.dataset.footstepId ? 'people' : 'discoveries',id:node.dataset.footstepId || node.dataset.discoveryId})));
            if (visibleTrackedRouteKey) {
                const memory = getExistingMemory();
                if (memory?.map) drawTrackedRoute(canvas,memory.map,positions,memory);
            }
            break;
        }
        // Grow only when the actual content cannot fit; never switch to a uniform grid.
        // On very large text settings retain location access rather than clip labels.
        if (attempt < 7) {
            canvas.style.setProperty('--mma-fit-height', `${height + (missingPlaces ? Math.max(160, Math.ceil(height * .3)) : 80)}px`);
            canvas.dataset.mmaFitHeight = 'true';
        } else {
            // All location nodes remain accessible even if an exceptional label set
            // exceeds the bounded packing space. Ordinary marker overflow is listed.
            for (const node of places) node.classList.remove('mma-marker-unplaced');
            for (const node of extras) node.classList.add('mma-marker-unplaced');
            mapMarkerOverflow.set(canvas, extras.map(node=>({kind:node.dataset.footstepId ? 'people' : 'discoveries',id:node.dataset.footstepId || node.dataset.discoveryId})));
        }
    }
    canvas.classList.remove('mma-marker-measuring');
    syncMapMarkerOverflowButton(canvas);
}


const mapCanvasLayoutKeys = new WeakMap();
const pendingMapCanvasBaseMeasurements = new WeakSet();

function getMapCanvasLayoutKey(memory) {
    const map = memory.map;
    // Only marker identities/order/anchors affect the existing collision layout.
    // Keep this key on the current canvas only; never cache hydrated memory.
    return JSON.stringify([
        getThemeKey(),
        (map?.locations || []).map(location => location.id),
        (map?.footsteps || []).filter(isRenderableMapFootstep).map(fp => [fp.id, fp.locationId]),
        (memory.discoveries || []).map(item => [item.id, item.locationId]),
    ]);
}

function getMapQuestCounts(map) {
    const counts = new Map();
    for (const event of map?.events || []) {
        if (event.status !== 'ignored') counts.set(event.locationId, (counts.get(event.locationId) || 0) + 1);
    }
    return counts;
}

function getMapLocationMarkerLabel(location, current, count) {
    return [location.name, current ? localizeMapUiText('현재 위치') : '', count ? mapUiFormat(count === 1 ? 'questCountOne' : 'questCount', count) : ''].filter(Boolean).join(' — ');
}

function refreshMapCanvasMarkers(memory) {
    if (!isMapOverlayVisible()) return;
    const canvas = document.getElementById('mma-map-canvas');
    if (!canvas || !memory?.map) return;
    if (mapCanvasLayoutKeys.get(canvas) !== getMapCanvasLayoutKey(memory)) {
        // Person/discovery ordering participates in collision avoidance.
        renderCanvas(memory);
        return;
    }
    const map = memory.map;
    const locations = new Map(map.locations.map(location => [String(location.id), location]));
    const counts = getMapQuestCounts(map);
    let geometryChanged = false;
    for (const node of canvas.querySelectorAll('.mma-node')) {
        const location = locations.get(node.dataset.id);
        if (!location) continue;
        const count = counts.get(location.id) || 0;
        const current = location.id === map.currentLocationId;
        const selected = location.id === memory.selectedLocationId;
        if (node.classList.contains('current-location') !== current) { node.classList.toggle('current-location', current); geometryChanged = true; }
        if (node.classList.contains('selected') !== selected) node.classList.toggle('selected', selected);
        if (current && node.getAttribute('aria-current') !== 'location') node.setAttribute('aria-current', 'location');
        else if (!current && node.hasAttribute('aria-current')) node.removeAttribute('aria-current');
        const label = getMapLocationMarkerLabel(location, current, count);
        if (node.title !== label) node.title = label;
        if (node.getAttribute('aria-label') !== label) node.setAttribute('aria-label', label);
        const icon = node.querySelector('b');
        const name = node.querySelector('.mma-node-label');
        if (icon && icon.textContent !== (location.icon || '📍')) icon.textContent = location.icon || '📍';
        if (name && name.textContent !== location.name) { name.textContent = location.name; geometryChanged = true; }
        const badge = node.querySelector('.mma-event-badge');
        if (!count && badge) { badge.remove(); geometryChanged = true; }
        else if (count && !badge) { node.insertAdjacentHTML('beforeend', eventBadgeForLocation(location.id, map, count)); geometryChanged = true; }
        else if (badge && badge.textContent !== String(count)) { badge.textContent = String(count); geometryChanged = true; }
    }
    const footsteps = new Map((map.footsteps || []).map(fp => [String(fp.id), fp]));
    for (const node of canvas.querySelectorAll('.mma-footstep')) {
        const fp = footsteps.get(node.dataset.footstepId);
        if (!fp) continue;
        const label = fp.visibleName ? fp.label : '???';
        const title = `${label} — ${fp.status || ''}`;
        if (node.title !== title) { node.title = title; node.setAttribute('aria-label', title); }
        const name = node.querySelector('em');
        if (name && name.textContent !== label) { name.textContent = label; geometryChanged = true; }
    }
    const discoveries = new Map((memory.discoveries || []).map(item => [String(item.id), item]));
    for (const node of canvas.querySelectorAll('.mma-discovery-marker')) {
        const item = discoveries.get(node.dataset.discoveryId);
        if (!item) continue;
        if (node.title !== item.title) node.title = item.title;
        const label = `${item.title} — ${item.locationName}`;
        if (node.getAttribute('aria-label') !== label) node.setAttribute('aria-label', label);
        const emoji = String(item.emoji || '').trim() || getDiscoveryCategoryIcon(item.category);
        const icon = node.querySelector('span');
        if (icon && icon.textContent !== emoji) icon.textContent = emoji;
    }
    syncMapDisplayCounts(memory);
    if (visibleTrackedRouteKey) refreshTrackedRoute(memory);
    if (geometryChanged) queueMapMarkerLayout(canvas, true);
}

function renderCanvas(memoryArg = null) {
    if (!isMapOverlayVisible()) return;
    const canvas = document.getElementById('mma-map-canvas');
    if (!canvas) return;
    // renderMapView already owns the current hydrated memory. Re-running
    // ensureMemory for every nested canvas render repeats normalization work.
    const memory = memoryArg || ensureMemory();
    const map = memory.map;
    const locations = map?.locations || [];
    const locationIndices = new Map();
    locations.forEach((location, index) => {
        if (!locationIndices.has(location.id)) locationIndices.set(location.id, index);
    });
    const questCounts = getMapQuestCounts(map);
    let handle = canvas.querySelector('#mma-map-resize-handle');
    if (!handle) {
        canvas.insertAdjacentHTML('beforeend', '<button id="mma-map-resize-handle" type="button" aria-label="지도판 세로 크기 조절" title="위아래로 드래그해 지도판 크기를 조절합니다."></button>');
        handle = canvas.querySelector('#mma-map-resize-handle');
    }
    for (const child of [...canvas.children]) if (child !== handle) child.remove();
    trackedRouteRenderKeys.delete(canvas);
    wireMapResizeHandle(canvas);
    if (!Number(canvas.dataset.mmaResizeBaseHeight) && !pendingMapCanvasBaseMeasurements.has(canvas)) {
        pendingMapCanvasBaseMeasurements.add(canvas);
        requestAnimationFrame(() => {
            pendingMapCanvasBaseMeasurements.delete(canvas);
            if (isMapOverlayVisible() && canvas.isConnected && !Number(canvas.dataset.mmaResizeBaseHeight)) rememberMapCanvasBaseHeight(canvas);
        });
    }

    const discoveryUi = getDiscoveryUiConfig();
    const discoverButton = document.createElement('button');
    discoverButton.type = 'button';
    discoverButton.className = 'mma-map-discovery-trigger';
    discoverButton.dataset.action = 'discover';
    discoverButton.title = discoveryUi.name;
    discoverButton.setAttribute('aria-label', discoveryUi.name);
    discoverButton.disabled = Boolean(activeMapGeneration);
    discoverButton.innerHTML = mapControlIcon({ marauder: 'wand-magic-sparkles', modern: 'satellite-dish', around: 'magnifying-glass' }[getThemeConfig().key], '⌕');
    discoverButton.addEventListener('click', event => {
        event.stopPropagation();
        requestDiscoveryGeneration();
    });
    canvas.appendChild(discoverButton);

    const positions = getNodePositions(locations.length);
    drawTrackedRoute(canvas, map, positions, memory);
    locations.forEach((loc, index) => {
        const pos = positions[index] || { x: 50, y: 50 };
        const node = document.createElement('button');
        const selectedClass = loc.id === memory.selectedLocationId ? 'selected' : '';
        const currentClass = loc.id === map.currentLocationId ? 'current-location' : '';
        node.type = 'button';
        node.className = `mma-node ${selectedClass} ${currentClass}`.trim();
        node.dataset.id = loc.id;
        const locationQuestCount = questCounts.get(loc.id) || 0;
        const locationLabel = getMapLocationMarkerLabel(loc, Boolean(currentClass), locationQuestCount);
        node.title = locationLabel;
        node.setAttribute('aria-label', locationLabel);
        if (currentClass) {
            node.setAttribute('aria-current', 'location');
        }
        node.innerHTML = `<b aria-hidden="true">${escapeHtml(loc.icon || '📍')}</b><span class="mma-node-label">${escapeHtml(loc.name)}</span><small class="mma-current-label" aria-hidden="true">현재 위치</small>${eventBadgeForLocation(loc.id, map, locationQuestCount)}`;
        node.addEventListener('click', () => selectLocation(loc.id));
        node.style.left = `${pos.x}%`;
        node.style.top = `${pos.y}%`;
        canvas.appendChild(node);
    });

    const occupiedPoints = locations.map((loc, index) => {
        const pos = positions[index] || { x: 50, y: 50 };
        return { x: pos.x, y: pos.y, r: 13 };
    });
    occupiedPoints.push({ x: 95, y: 7, r: 10.5 });
    occupiedPoints.push({ x: 96, y: 94, r: 9 });
    const footstepCountByLocation = {};

    (map?.footsteps || []).filter(isRenderableMapFootstep).forEach((fp, index) => {
        const locIndex = locationIndices.get(fp.locationId);
        if (locIndex === undefined) return;
        const pos = positions[locIndex] || { x: 50, y: 50 };
        const localIndex = footstepCountByLocation[fp.locationId] || 0;
        footstepCountByLocation[fp.locationId] = localIndex + 1;
        const footPos = getFootstepPosition(pos, localIndex, index, occupiedPoints);
        if (footPos) occupiedPoints.push({ x: footPos.x, y: footPos.y, r: 8 });
        const foot = document.createElement('button');
        foot.type = 'button';
        foot.className = `mma-footstep ${isModernTheme() ? 'mma-modern-tracker' : ''}`.trim();
        if (footPos) {
            foot.style.left = `${footPos.x}%`;
            foot.style.top = `${footPos.y}%`;
            foot.dataset.mmaPreferredX = footPos.x;
            foot.dataset.mmaPreferredY = footPos.y;
        }
        foot.title = `${fp.visibleName ? fp.label : '???'} — ${fp.status || ''}`;
        foot.setAttribute('aria-label', foot.title);
        foot.dataset.footstepId = fp.id;
        foot.dataset.locationId = fp.locationId;
        foot.innerHTML = isModernTheme()
            ? `<span class="mma-tracker-dot" aria-hidden="true"></span><em>${escapeHtml(fp.visibleName ? fp.label : '???')}</em>`
            : `<span class="mma-person-mark" aria-hidden="true">${isMarauderTheme() ? '👣' : '●'}</span><em>${escapeHtml(fp.visibleName ? fp.label : '???')}</em>`;
        foot.addEventListener('click', (event) => {
            event.stopPropagation();
            handleFootstepClick(fp.id);
        });
        canvas.appendChild(foot);
    });

    const discoveryCountByLocation = {};
    (memory.discoveries || []).forEach((item, index) => {
        const locIndex = locationIndices.get(item.locationId);
        if (locIndex === undefined) return;
        const anchor = positions[locIndex] || { x: 50, y: 50 };
        const localIndex = discoveryCountByLocation[item.locationId] || 0;
        discoveryCountByLocation[item.locationId] = localIndex + 1;
        const markerPos = getFootstepPosition(anchor, localIndex + 5, index + 19, occupiedPoints);
        occupiedPoints.push({ x: markerPos.x, y: markerPos.y, r: 8 });
        const marker = document.createElement('button');
        marker.type = 'button';
        marker.className = 'mma-discovery-marker';
        marker.style.left = `${markerPos.x}%`;
        marker.style.top = `${markerPos.y}%`;
        marker.style.setProperty('--mma-discovery-delay', `${-((index % 7) * 0.43)}s`);
        marker.dataset.discoveryId = item.id;
        marker.dataset.locationId = item.locationId;
        marker.dataset.mmaPreferredX = markerPos.x;
        marker.dataset.mmaPreferredY = markerPos.y;
        marker.title = item.title;
        marker.setAttribute('aria-label', `${item.title} — ${item.locationName}`);
        marker.innerHTML = `<span aria-hidden="true">${escapeHtml(String(item.emoji || '').trim() || getDiscoveryCategoryIcon(item.category))}</span>`;
        marker.addEventListener('click', event => {
            event.stopPropagation();
            renderDiscoveryPanel(item.id);
        });
        canvas.appendChild(marker);
    });
    mapCanvasLayoutKeys.set(canvas, getMapCanvasLayoutKey(memory));
    canvas.classList.toggle('mma-hide-people', !showMapPeople);
    canvas.classList.toggle('mma-hide-discoveries', !showMapDiscoveries);
    syncMapDisplayCounts(memory);
    queueMapMarkerLayout(canvas, true);
}

function renderDiscoveryListPanel() {
    if (!isMapOverlayVisible()) return;
    const panel = document.getElementById('mma-side-panel');
    if (!panel) return;
    syncQuestViewButton(false);
    const memory = ensureMemory();
    const ui = getDiscoveryUiConfig();
    const items = memory.discoveries || [];
    panel.innerHTML = `
        <div class="mma-place-card mma-discovery-list-panel">
            <header class="mma-place-header">
                <div><span class="mma-place-icon">${escapeHtml(ui.icon)}</span><strong>${escapeHtml(ui.panelTitle)}</strong></div>
                <button aria-label="위치 카드로 돌아가기" title="위치 카드로 돌아가기" data-action="back">${mapControlIcon('reply', '↩')}</button>
            </header>
            <p class="mma-panel-note">${items.length ? `${items.length}개의 발견이 현재 지도에 표시됩니다.` : '현재 표시할 발견이 없습니다.'}</p>
            <div class="mma-discovery-list">
                ${items.map(item => {
                    const emoji = String(item.emoji || '').trim() || getDiscoveryCategoryIcon(item.category);
                    const observation = item.observation || item.body || item.summary || '';
                    return `
                    <button type="button" class="mma-discovery-list-card" data-discovery-open="${escapeHtml(item.id)}">
                        <span class="mma-discovery-card-icon">${escapeHtml(emoji)}</span>
                        <span><b>${escapeHtml(item.title)}</b><small>📍 ${escapeHtml(item.locationName)} · ${escapeHtml(getDiscoveryEvidenceLabel(item.evidenceLevel))}</small><em>${escapeHtml(stripLong(observation, 150))}</em></span>
                    </button>`;
                }).join('') || '<p class="mma-empty">표시할 발견이 없습니다.</p>'}
            </div>
        </div>`;
    panel.querySelector('[data-action="back"]')?.addEventListener('click', () => renderLocationPanel(memory.selectedLocationId));
    panel.querySelectorAll('[data-discovery-open]').forEach(button => {
        button.addEventListener('click', () => renderDiscoveryPanel(button.dataset.discoveryOpen));
    });
}

function renderDiscoveryPanel(discoveryId) {
    if (!isMapOverlayVisible()) return;
    const panel = document.getElementById('mma-side-panel');
    if (!panel) return;
    syncQuestViewButton(false);
    const memory = ensureMemory();
    const item = (memory.discoveries || []).find(entry => entry.id === discoveryId);
    if (!item) {
        renderDiscoveryListPanel();
        return;
    }
    const ui = getDiscoveryUiConfig();
    const emoji = String(item.emoji || '').trim() || getDiscoveryCategoryIcon(item.category);
    const focus = item.focus || item.title;
    const focusContext = item.focusContext || '';
    const observation = item.observation || item.body || item.summary || '';
    const stakes = item.stakes || '';
    const interactions = uniqueStrings(item.interactions || [], 3);
    const sourceAnchors = uniqueStrings(item.sourceAnchors || [], 4);
    panel.innerHTML = `
        <div class="mma-place-card mma-discovery-panel">
            <header class="mma-place-header">
                <div><span class="mma-place-icon">${escapeHtml(emoji)}</span><strong>${escapeHtml(item.title)}</strong></div>
                <button aria-label="${escapeHtml(mapUiFormat('backList', localizeMapUiText(ui.panelTitle)))}" title="${escapeHtml(mapUiFormat('backList', localizeMapUiText(ui.panelTitle)))}" data-action="back">${mapControlIcon('reply', '↩')}</button>
            </header>
            <div class="mma-event-location">📍 ${escapeHtml(item.locationName)} · ${escapeHtml(getDiscoveryEvidenceLabel(item.evidenceLevel))}</div>
            <section class="mma-info-block mma-discovery-body">
                <h4>🔎 지금 발견한 것</h4>
                <p><b>${escapeHtml(focus)}</b>${focusContext ? ` — ${escapeHtml(focusContext)}` : ''}</p>
                <p>${escapeHtml(observation)}</p>
                <p class="mma-evidence-note">${escapeHtml(mapUiFormat('evidenceDisclaimer'))}</p>
            </section>
            ${stakes ? `<section class="mma-info-block"><h4>⏳ 이대로 두면</h4><p>${escapeHtml(stakes)}</p></section>` : ''}
            ${interactions.length ? `<section class="mma-info-block"><h4>↗️ 해볼 수 있는 일</h4><ul>${interactions.map(action => `<li>${escapeHtml(action)}</li>`).join('')}</ul></section>` : ''}
            ${item.participants?.length ? `<section class="mma-info-block"><h4>👥 관련 인물</h4><ul>${item.participants.map(person => `<li>${escapeHtml(person)}</li>`).join('')}</ul></section>` : ''}
            ${sourceAnchors.length ? `<details class="mma-evidence-anchors"><summary>${escapeHtml(localizeMapUiText('📎 판단 근거'))}</summary><ul>${sourceAnchors.map(anchor => `<li>${escapeHtml(anchor)}</li>`).join('')}</ul></details>` : ''}
            <footer class="mma-place-actions mma-discovery-actions">
                <div class="mma-event-actions">${renderActionButtons('discovery', item.id)}</div>
                <button type="button" class="mma-discovery-dismiss" data-discovery-dismiss="${escapeHtml(item.id)}">현재 지도에서 숨기기</button>
            </footer>
        </div>`;
    panel.querySelector('[data-action="back"]')?.addEventListener('click', renderDiscoveryListPanel);
    panel.querySelectorAll('[data-event-action]').forEach(button => {
        button.addEventListener('click', () => handleManageAction(button.dataset.type, button.dataset.id, button.dataset.eventAction));
    });
    panel.querySelector('[data-discovery-dismiss]')?.addEventListener('click', () => dismissDiscovery(discoveryId));
}

async function dismissDiscovery(discoveryId) {
    const memory = ensureMemory();
    const item = (memory.discoveries || []).find(entry => entry.id === discoveryId);
    if (!item) return;
    const canvas = isMapOverlayVisible() ? document.getElementById('mma-map-canvas') : null;
    const layoutBefore = canvas ? getMapCanvasLayoutKey(memory) : '';
    const wasLast = memory.discoveries.at(-1) === item;
    updateDiscoveryHistoryOutcome(memory, item, 'excluded');
    memory.discoveries = memory.discoveries.filter(entry => entry.id !== discoveryId);
    const layoutAfter = canvas ? getMapCanvasLayoutKey(memory) : '';
    if (!await saveMemory(memory)) return;
    if (!isMapOverlayVisible() || getExistingMemory() !== memory) return;
    if (wasLast && canvas?.isConnected && mapCanvasLayoutKeys.get(canvas) === layoutBefore
        && getMapCanvasLayoutKey(memory) === layoutAfter) {
        canvas.querySelector(`.mma-discovery-marker[data-discovery-id="${CSS.escape(String(discoveryId))}"]`)?.remove();
        mapCanvasLayoutKeys.set(canvas, layoutAfter);
        queueMapMarkerLayout(canvas, true);
    }
    // Earlier removals may change later collision positions.
    refreshMapCanvasMarkers(memory);
    renderDiscoveryListPanel();
}

function eventBadgeForLocation(locationId, map = ensureMemory().map, count = null) {
    count ??= (map?.events || []).filter(e => e.locationId === locationId && e.status !== 'ignored').length;
    return count ? `<i class="mma-event-badge">${count}</i>` : '';
}

function getNodePositions(count) {
    const presets = {
        1: [{ x: 50, y: 48 }],
        2: [{ x: 36, y: 45 }, { x: 64, y: 52 }],
        3: [{ x: 50, y: 24 }, { x: 30, y: 62 }, { x: 70, y: 62 }],
        4: [{ x: 28, y: 28 }, { x: 68, y: 28 }, { x: 34, y: 68 }, { x: 72, y: 64 }],
        5: [{ x: 50, y: 18 }, { x: 24, y: 40 }, { x: 76, y: 42 }, { x: 34, y: 76 }, { x: 66, y: 74 }],
        6: [{ x: 50, y: 14 }, { x: 23, y: 32 }, { x: 76, y: 34 }, { x: 24, y: 68 }, { x: 76, y: 70 }, { x: 50, y: 84 }],
        7: [{ x: 50, y: 12 }, { x: 22, y: 28 }, { x: 78, y: 30 }, { x: 22, y: 58 }, { x: 78, y: 60 }, { x: 38, y: 84 }, { x: 64, y: 82 }],
        8: [{ x: 48, y: 11 }, { x: 21, y: 25 }, { x: 77, y: 25 }, { x: 18, y: 52 }, { x: 82, y: 52 }, { x: 28, y: 78 }, { x: 68, y: 80 }, { x: 50, y: 52 }],
        9: [{ x: 50, y: 10 }, { x: 22, y: 24 }, { x: 78, y: 24 }, { x: 16, y: 50 }, { x: 84, y: 50 }, { x: 24, y: 76 }, { x: 76, y: 76 }, { x: 50, y: 88 }, { x: 50, y: 50 }],
        10: [{ x: 50, y: 9 }, { x: 22, y: 22 }, { x: 78, y: 22 }, { x: 15, y: 47 }, { x: 85, y: 47 }, { x: 20, y: 72 }, { x: 80, y: 72 }, { x: 42, y: 86 }, { x: 62, y: 86 }, { x: 50, y: 50 }],
        11: [{ x: 50, y: 8 }, { x: 20, y: 20 }, { x: 80, y: 20 }, { x: 14, y: 42 }, { x: 86, y: 42 }, { x: 18, y: 68 }, { x: 82, y: 68 }, { x: 36, y: 86 }, { x: 64, y: 86 }, { x: 50, y: 50 }, { x: 50, y: 72 }],
        12: [{ x: 50, y: 8 }, { x: 20, y: 18 }, { x: 80, y: 18 }, { x: 13, y: 39 }, { x: 87, y: 39 }, { x: 15, y: 64 }, { x: 85, y: 64 }, { x: 32, y: 84 }, { x: 68, y: 84 }, { x: 50, y: 50 }, { x: 36, y: 58 }, { x: 64, y: 58 }],
    };
    return presets[count] || presets[12];
}

function getBonbonJourneyPositions(count) {
    const nodeCount = Math.max(0, Math.floor(Number(count) || 0));
    if (!nodeCount) return [];
    const journeyPoints = [
        { x: 15, y: 20 },
        { x: 31, y: 15 },
        { x: 48, y: 14 },
        { x: 66, y: 17 },
        { x: 80, y: 25 },
        { x: 78, y: 38 },
        { x: 62, y: 46 },
        { x: 42, y: 49 },
        { x: 23, y: 57 },
        { x: 19, y: 69 },
        { x: 36, y: 79 },
        { x: 58, y: 82 },
        { x: 82, y: 87 },
    ];
    if (nodeCount === 1) return [{ x: 50, y: 48 }];
    return Array.from({ length: nodeCount }, (_, index) => {
        const pointIndex = Math.round((index * (journeyPoints.length - 1)) / (nodeCount - 1));
        return { ...journeyPoints[pointIndex] };
    });
}

function getBonbonJourneyDiscoveryPosition(anchor, localIndex, globalIndex, occupiedPoints) {
    const offsets = [
        { x: -10, y: -12 },
        { x: 11, y: -10 },
        { x: 12, y: 9 },
        { x: -11, y: 10 },
        { x: 0, y: -16 },
        { x: 15, y: 1 },
        { x: 0, y: 15 },
        { x: -15, y: 0 },
    ];
    for (let attempt = 0; attempt < 32; attempt++) {
        const placementIndex = Math.max(0, localIndex) + attempt + Math.abs(globalIndex % 3);
        const offset = offsets[placementIndex % offsets.length];
        const lane = Math.floor(placementIndex / offsets.length);
        const multiplier = 1 + (lane * .34);
        const x = clampPositionValue(anchor.x + (offset.x * multiplier), 6, 94);
        const y = clampPositionValue(anchor.y + (offset.y * multiplier), 8, 92);
        if (!hasFootstepCollision(x, y, occupiedPoints, 9)) return { x, y };
    }
    return getFootstepPosition(anchor, localIndex + 5, globalIndex, occupiedPoints);
}


function clampPositionValue(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function hasFootstepCollision(x, y, occupiedPoints, minDistance = 10.5) {
    return occupiedPoints.some(point => {
        const required = Math.max(minDistance, point.r || 0);
        const dx = x - point.x;
        const dy = y - point.y;
        return Math.sqrt((dx * dx) + (dy * dy)) < required;
    });
}

function getFootstepPosition(anchor, localIndex, globalIndex, occupiedPoints) {
    const angleSeeds = [225, 315, 150, 30, 265, 95, 195, 345, 120, 60, 285, 15];
    const centerCandidates = [
        { x: 50, y: 50 },
        { x: 42, y: 55 },
        { x: 58, y: 55 },
        { x: 50, y: 64 },
        { x: 36, y: 46 },
        { x: 64, y: 46 },
    ];

    for (let attempt = 0; attempt < 22; attempt++) {
        const ring = Math.floor((localIndex + attempt) / angleSeeds.length);
        const radius = 9 + (ring * 4) + ((globalIndex % 3) * 1.2);
        const angle = (angleSeeds[(localIndex + attempt) % angleSeeds.length] + ((globalIndex * 11) % 29)) * (Math.PI / 180);
        const x = clampPositionValue(anchor.x + (Math.cos(angle) * radius), 8, 92);
        const y = clampPositionValue(anchor.y + (Math.sin(angle) * radius), 10, 90);
        if (!hasFootstepCollision(x, y, occupiedPoints, 10.5)) return { x, y };
    }

    for (const candidate of centerCandidates) {
        if (!hasFootstepCollision(candidate.x, candidate.y, occupiedPoints, 10.5)) return candidate;
    }

    for (let y = 13; y <= 88; y += 7.5) {
        for (let x = 10; x <= 90; x += 7.5) {
            if (!hasFootstepCollision(x, y, occupiedPoints, 9)) return { x, y };
        }
    }

    return {
        x: clampPositionValue(anchor.x + (((globalIndex % 5) - 2) * 3), 8, 92),
        y: clampPositionValue(anchor.y + 12 + (((globalIndex % 4) - 1.5) * 3), 10, 90),
    };
}

function selectLocation(locationId, memoryArg = null) {
    const memory = memoryArg || ensureMemory();
    const map = memory.map;
    if (!map) return;
    const location = map.locations.find(l => l.id === locationId) || (!locationId ? map.locations[0] : null);
    if (!location) {
        toast('현재 지도에서 해당 위치를 찾을 수 없습니다.', 'info');
        return;
    }
    const selectedLocationChanged = memory.selectedLocationId !== location.id;
    memory.selectedLocationId = location.id;
    // Opening/redrawing an existing map is not a user state change. Avoid
    // re-saving a large JSONL on every map open or repeat selection click.
    if (selectedLocationChanged) saveMemory();
    if (!isMapOverlayVisible()) return;
    if (selectedLocationChanged) {
        const canvas = document.getElementById('mma-map-canvas');
        canvas?.querySelectorAll('.mma-node.selected').forEach(node => {
            if (node.dataset.id !== String(location.id)) node.classList.remove('selected');
        });
        canvas?.querySelector(`.mma-node[data-id="${CSS.escape(String(location.id))}"]`)?.classList.add('selected');
    }
    renderLocationPanel(location.id, memory);
}


function stripEventLinesFromLocationPalette(text) {
    return String(text || '')
        .split(/\n+/)
        .filter(line => !/^\s*(?:✨\s*)?(?:지도\s*)?사건\s*\d*\s*[—:-]/.test(line.trim()))
        .join('\n')
        .trim();
}

function splitKoreanSentences(text) {
    return String(text || '')
        .replace(/\s+/g, ' ')
        .match(/[^.!?。！？]+[.!?。！？]?/g) || [];
}

function isEventLikePaletteSentence(sentence, relatedEvents = []) {
    const s = String(sentence || '').trim();
    if (!s) return true;

    // Keep the place card rich. Only remove explicit event-heading lines that
    // belong in the dedicated ✨ section below; tension, rumors, clues, and
    // choices are exactly the flavor the 🎨 palette is meant to retain.
    if (/^(?:✨\s*)?(?:(?:지도\s*)?사건|map\s*event|event)\s*\d*\s*[—:-]/i.test(s)) return true;

    return (relatedEvents || []).some(event => {
        const title = String(event.title || '').trim();
        return title && new RegExp(`^(?:✨\\s*)?${escapeRegExp(title)}\\s*[—:-]`, 'i').test(s);
    });
}

function escapeRegExp(value) {
    return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function paletteComparisonKey(text) {
    return String(text || '')
        .replace(/\s+/g, ' ')
        .replace(/[“”"'‘’.,!?。！？…]/g, '')
        .trim()
        .toLowerCase();
}

function buildDisplaySituation(location, relatedEvents = []) {
    // situation is the primary scene card; details is the model's second local
    // beat. Show both when they are genuinely different so the palette keeps
    // its atmosphere, current action, and narrative aftertaste together.
    const situation = stripEventLinesFromLocationPalette(location?.situation);
    const palette = splitKoreanSentences(situation)
        .filter(sentence => !isEventLikePaletteSentence(sentence, relatedEvents))
        .join(' ')
        .trim();

    const rawDetails = stripEventLinesFromLocationPalette(location?.details);
    const companion = splitKoreanSentences(rawDetails)
        .filter(sentence => !isEventLikePaletteSentence(sentence, relatedEvents))
        .join(' ')
        .trim();

    const paletteKey = paletteComparisonKey(palette);
    const companionKey = paletteComparisonKey(companion);
    const hasDistinctCompanion = companionKey
        && companionKey !== paletteKey
        && !paletteKey.includes(companionKey)
        && !companionKey.includes(paletteKey);

    if (palette && hasDistinctCompanion) return `${palette}\n\n${companion}`;
    return palette || companion || '양피지가 아직 이 장소의 분위기를 충분히 그려내지 못하고 있습니다. 이 장소만 새로고침하면 현재 상황을 다시 읽을 수 있습니다.';
}

function isGenericEventTitle(title) {
    return /^\s*지도\s*사건\s*\d+\s*$/u.test(String(title || ''));
}

function getEventDisplayTitle(event, location = null) {
    const rawTitle = String(event?.title || '').trim();
    if (rawTitle && !isGenericEventTitle(rawTitle)) return rawTitle;
    const locationName = String(location?.name || event?.locationName || '').trim();
    return locationName || '현재 위치';
}

function getEventDisplayLocationName(event, location = null) {
    return String(location?.name || event?.locationName || '').trim() || '알 수 없는 위치';
}

function getEventRewardText(event) {
    const reward = String(event?.reward || event?.possibleReward || event?.outcome || '').trim();
    return reward && reward !== '보상 정보 없음' ? reward : localizeMapUiText('보상 정보 없음');
}

function renderQuestReward(event) {
    return `<p class="mma-event-detail mma-quest-reward"><b>🎁 예상 보상</b>: ${escapeHtml(getEventRewardText(event))}</p>`;
}

function getQuestApplicationStatus(event, memory) {
    const sourceId = `event:${event.id}`;
    return (memory.managedItems || []).find(item => item.sourceId === sourceId)?.status || event.status || 'available';
}

function renderLocationEventSummaryCard(event, location, memory, showLocation = false) {
    const status = getQuestApplicationStatus(event, memory);
    return `
        <article class="mma-event-card ${escapeHtml(status)}">
            <div class="mma-event-title"><b data-mma-no-translate>${escapeHtml(getEventDisplayTitle(event, location))}</b><span>${escapeHtml(statusLabel(status))}</span></div>
            ${showLocation ? `<div class="mma-event-location"><button type="button" class="mma-quest-place" data-action="quest-location" data-location-id="${escapeHtml(event.locationId)}" title="장소 열기" ${location ? '' : 'disabled'}>${mapControlIcon('location-dot', '⌖')} <span data-mma-no-translate>${escapeHtml(getEventDisplayLocationName(event, location))}</span></button></div>` : ''}
            <p data-mma-no-translate>${escapeHtml(event.summary || '')}</p>
            ${event.details ? `<p class="mma-event-detail" data-mma-no-translate>${escapeHtml(event.details)}</p>` : ''}
            ${renderQuestReward(event)}
            <div class="mma-event-actions">${renderActionButtons('event', event.id, status)}</div>
        </article>
    `;
}

function renderAllQuests(memory) {
    if (!isMapOverlayVisible()) return;
    const panel = document.getElementById('mma-side-panel');
    if (!panel || !memory.map) return;
    const locations = new Map(memory.map.locations.map(location => [location.id, location]));
    const events = memory.map.events || [];
    const markup = `
        <section class="mma-quest-panel" data-mma-direct-quests="all">
            <header class="mma-place-header">
                <div><span class="mma-place-icon">${mapControlIcon('list-check', '☷')}</span><strong>전체 퀘스트</strong></div>
                <button type="button" data-action="quest-back" aria-label="위치 카드로 돌아가기" title="위치 카드로 돌아가기">${mapControlIcon('reply', '↩')}</button>
            </header>
            ${events.length ? events.map(event => renderLocationEventSummaryCard(event, locations.get(event.locationId), memory, true)).join('') : '<p class="mma-empty">현재 지도에 퀘스트가 없습니다.</p>'}
        </section>
    `;
    if (questPanelMarkup.get(panel.firstElementChild) !== markup) {
        panel.innerHTML = markup;
        questPanelMarkup.set(panel.firstElementChild, markup);
    }
    wireDirectQuestView(panel, memory);
    syncQuestViewButton(true);
}

const questPanelMarkup = new WeakMap();

const locationPanelMarkup = new WeakMap();

function renderLocationPanel(locationId, memoryArg = null) {
    if (!isMapOverlayVisible()) return;
    const panel = document.getElementById('mma-side-panel');
    if (!panel) return;
    // The parent map view or location selector already owns this memory.
    // Avoid rehydrating a large shared notebook for a passive panel redraw.
    const memory = memoryArg || ensureMemory();
    const map = memory.map;
    const location = map?.locations.find(l => l.id === locationId);
    if (!location) return;
    syncQuestViewButton(false);
    const relatedEvents = (map.events || []).filter(e => e.locationId === location.id && e.status !== 'ignored');

    const markup = `
        <div class="mma-place-card" data-mma-direct-quests="location" data-mma-location-id="${escapeHtml(location.id)}">
            <header class="mma-place-header">
                <div><span class="mma-place-icon">${escapeHtml(location.icon || '📍')}</span><strong>${escapeHtml(location.name)}</strong></div>
                <button aria-label="이 장소만 다시 새로고침" title="이 장소만 다시 새로고침" data-action="refresh-location">${mapControlIcon('arrows-rotate', '↻')}</button>
            </header>
            <section class="mma-info-block">
                <h4>${escapeHtml(getThemeConfig().locationInfoIcon || '🎨')}</h4>
                <p data-mma-no-translate>${escapeHtml(buildDisplaySituation(location, relatedEvents))}</p>
            </section>
            <section class="mma-info-block">
                <h4>👥</h4>
                <ul>${location.present.map(p => `<li data-mma-no-translate>${escapeHtml(p)}</li>`).join('') || '<li>인물이 뚜렷하게 보이지 않음</li>'}</ul>
            </section>
            ${relatedEvents.length ? `
            <section class="mma-info-block">
                <h4>✨ 퀘스트</h4>
                <div class="mma-location-events">${relatedEvents.map(event => renderLocationEventSummaryCard(event, location, memory)).join('')}</div>
            </section>` : ''}
            <footer class="mma-place-actions">
                <button data-action="actions">${mapControlIcon('book', '▤')} 반영</button>
            </footer>
        </div>
    `;
    if (isViewingLocationPanel(location.id) && locationPanelMarkup.get(panel.firstElementChild) === markup) return;
    panel.innerHTML = markup;
    locationPanelMarkup.set(panel.firstElementChild, markup);
    wireDirectQuestView(panel, memory);
    panel.querySelector('[data-action="refresh-location"]')?.addEventListener('click', () => refreshLocation(location.id));
    panel.querySelector('[data-action="actions"]')?.addEventListener('click', () => renderActionPanel(location.id, false));
    refreshMapGenerationControls();
}

function statusLabel(status) {
    return {
        available: '진행 가능',
        observed: '수집',
        held: '수집',
        ignored: '제외',
        injected: '매번 반영',
        char_notice: '캐릭터 인지',
        user_notice: '유저 인지',
    }[status] || status;
}

function renderActionPanel(locationFilterId = null, globalView = false) {
    if (!isMapOverlayVisible()) return;
    const panel = document.getElementById('mma-side-panel');
    if (!panel) return;
    syncQuestViewButton(false);
    const memory = ensureMemory();
    const map = memory.map;

    if (globalView) {
        const active = getManagedPanelItems(memory);
        panel.innerHTML = `
            <div class="mma-action-panel">
                <header class="mma-place-header">
                    <div><span class="mma-place-icon">${mapControlIcon('book')}</span><strong>수첩 반영</strong></div>
                    <button aria-label="위치 카드로 돌아가기" title="위치 카드로 돌아가기" data-action="back">${mapControlIcon('reply', '↩')}</button>
                </header>
                <p class="mma-panel-note">반영 또는 수집으로 선택해 둔 항목만 표시됩니다. 여기에서 반영 방식 변경 또는 주입 해제를 처리할 수 있습니다.</p>
                ${active.length ? active.map(item => renderManagedItemCard(item)).join('') : '<p class="mma-empty">현재 반영 또는 수집 중인 항목이 없습니다.</p>'}
            </div>
        `;
        panel.querySelector('[data-action="back"]')?.addEventListener('click', () => renderLocationPanel(memory.selectedLocationId));
        panel.querySelectorAll('[data-event-action]').forEach(button => {
            button.addEventListener('click', () => handleManageAction(button.dataset.type, button.dataset.id, button.dataset.eventAction));
        });
        return;
    }

    const selectedLocation = locationFilterId ? map?.locations.find(l => l.id === locationFilterId) : null;
    const events = (map?.events || []).filter(e => e.status !== 'ignored' && (!locationFilterId || e.locationId === locationFilterId));

    panel.innerHTML = `
        <div class="mma-action-panel">
            <header class="mma-place-header">
                <div><span class="mma-place-icon">${mapControlIcon('book')}</span><strong>수첩 반영</strong></div>
                <button aria-label="위치 카드로 돌아가기" title="위치 카드로 돌아가기" data-action="back">${mapControlIcon('reply', '↩')}</button>
            </header>
            <p class="mma-panel-note">장소와 퀘스트는 각각 따로 수집하거나 반영할 수 있습니다.</p>
            ${selectedLocation ? `<h4 class="mma-section-title">장소 정보를 선택하고 연결 퀘스트는 따로 결정할 수 있어요.</h4>${renderLocationManageCard(selectedLocation)}` : ''}
            ${events.length ? `<h4 class="mma-section-title">퀘스트만 반영할까요?</h4>${events.map(event => renderEventCard(event, memory)).join('')}` : ''}
            ${!selectedLocation && !events.length ? '<p class="mma-empty">반영할 위치나 사건이 없습니다.</p>' : ''}
        </div>
    `;
    panel.querySelector('[data-action="back"]')?.addEventListener('click', () => renderLocationPanel(memory.selectedLocationId));
    panel.querySelectorAll('[data-event-action]').forEach(button => {
        button.addEventListener('click', () => handleManageAction(button.dataset.type, button.dataset.id, button.dataset.eventAction));
    });
}


function renderLocationManageCard(location) {
    return `
        <article class="mma-event-card location-manage">
            <div class="mma-event-title"><b>📍 ${escapeHtml(location.name)} 전체</b><span>장소</span></div>
            <p>${escapeHtml(stripLong(location.situation, 520))}</p>
            ${location.present?.length ? `<p class="mma-event-detail">👥 ${escapeHtml(location.present.join(', '))}</p>` : ''}
            <div class="mma-event-actions">
                ${renderActionButtons('location', location.id)}
            </div>
        </article>
    `;
}

function renderEventCard(event, memory = ensureMemory()) {
    const location = memory.map?.locations.find(l => l.id === event.locationId);
    const status = getQuestApplicationStatus(event, memory);
    return `
        <article class="mma-event-card ${escapeHtml(status)}">
            <div class="mma-event-title"><b>${escapeHtml(getEventDisplayTitle(event, location))}</b><span>${escapeHtml(statusLabel(status))}</span></div>
            <div class="mma-event-location">📍 ${escapeHtml(getEventDisplayLocationName(event, location))}</div>
            <p>${escapeHtml(event.summary)}</p>
            ${event.details ? `<p class="mma-event-detail">${escapeHtml(event.details)}</p>` : ''}
            ${renderQuestReward(event)}
            <div class="mma-event-actions">
                ${renderActionButtons('event', event.id, status)}
            </div>
        </article>
    `;
}

function renderManagedItemCard(item) {
    return `
        <article class="mma-event-card ${escapeHtml(item.status)}">
            <div class="mma-event-title"><b>${escapeHtml(getEventDisplayTitle(item))}</b><span>${statusLabel(item.status)}</span></div>
            <div class="mma-event-location">📍 ${escapeHtml(getEventDisplayLocationName(item))}</div>
            <p>${escapeHtml(stripLong(item.summary || item.situation || '', 420))}</p>
            ${item.details ? `<p class="mma-event-detail">${escapeHtml(item.details)}</p>` : ''}
            ${item.type === 'event' ? renderQuestReward(item) : ''}
            <div class="mma-event-actions">
                ${renderActionButtons('managed', item.id, item.status)}
            </div>
        </article>
    `;
}

function renderActionButtons(type, id, status = null) {
    const safeType = escapeHtml(type);
    const safeId = escapeHtml(id);
    if (status == null && type === 'managed') status = ensureMemory().managedItems.find(item => item.id === id)?.status;
    const activeStatus = status === 'observed' ? 'held' : status;
    const button = (action, icon, title) => {
        const active = action !== 'remove' && activeStatus === actionToStatus(action) ? ' active' : '';
        const label = escapeHtml(localizeMapUiText(title));
        return `<button type="button" class="mma-action-choice${active}" aria-pressed="${Boolean(active)}" aria-label="${label}" title="${label}" data-type="${safeType}" data-id="${safeId}" data-event-action="${action}">${icon}</button>`;
    };

    if (type === 'managed') {
        return [
            button('inject', mapControlIcon('wand-magic-sparkles', '+'), '일반 반영으로 변경'),
            button('char', mapControlIcon('user', 'C'), '캐릭터가 먼저 눈치챔으로 변경'),
            button('user', mapControlIcon('person', 'U'), '유저가 먼저 눈치챔으로 변경'),
            button('hold', mapControlIcon('book', '▤'), '수집으로 변경'),
            button('remove', mapControlIcon('trash', '×'), '반영 설정만 해제'),
        ].join('');
    }

    return [
        button('inject', mapControlIcon('wand-magic-sparkles', '+'), '다음 응답부터 일반 반영'),
        button('char', mapControlIcon('user', 'C'), '캐릭터가 먼저 눈치챔'),
        button('user', mapControlIcon('person', 'U'), '유저가 먼저 눈치챔'),
        button('hold', mapControlIcon('book', '▤'), '수첩에 수집'),
        ...(type === 'event' && ['held', 'injected', 'char_notice', 'user_notice'].includes(activeStatus)
            ? [button('remove', mapControlIcon('trash', '×'), '반영 설정만 해제')] : []),
    ].join('');
}


function getManageTargetInfo(type, id) {
    const memory = ensureMemory();
    const map = memory.map;
    if (!map) return { title: '선택한 항목', locationName: '알 수 없는 위치', kind: '항목', subject: '선택한 항목' };
    if (type === 'managed') {
        const item = memory.managedItems.find(x => x.id === id);
        const kind = item?.type === 'location' || item?.type === 'recommendation'
            ? '장소'
            : item?.type === 'footstep' || item?.type === 'tracked'
                ? '인물'
                : item?.type === 'discovery'
                    ? '발견'
                    : '사건';
        return { title: item?.title || '선택한 항목', locationName: item?.locationName || '알 수 없는 위치', kind, subject: item?.title || '선택한 항목' };
    }
    if (type === 'location') {
        const loc = map.locations.find(l => l.id === id);
        return { title: loc?.name || '선택한 장소', locationName: loc?.name || '알 수 없는 위치', kind: '장소', subject: `${loc?.name || '선택한 장소'}의 상황` };
    }
    if (type === 'discovery') {
        const item = (memory.discoveries || []).find(entry => entry.id === id);
        return { title: item?.title || '선택한 발견', locationName: item?.locationName || '알 수 없는 위치', kind: '발견', subject: item?.title || '선택한 발견' };
    }
    if (type === 'recommendation') {
        const item = (memory.recommendations || []).find(x => x.id === id);
        return { title: item?.title || '검색 장소', locationName: getRecommendationLocationLabel(item || {}), kind: '장소', subject: item?.title || '검색 장소' };
    }
    if (type === 'tracked') {
        const tracked = memory.trackedPeople?.[id];
        return { title: `${tracked?.name || '추적 중인 인물'}의 동선`, locationName: tracked?.lastLocation || '위치 신호 흐림', kind: '인물', subject: `${tracked?.name || '추적 중인 인물'}의 동선` };
    }
    if (type === 'footstep') {
        const profile = memory.footstepProfiles?.[id];
        const footstep = map.footsteps?.find(fp => fp.id === id);
        const loc = map.locations.find(l => l.id === footstep?.locationId);
        const title = `${profile?.name || footstep?.label || '선택한 인물'}의 현재 상태`;
        return { title, locationName: profile?.currentLocation || loc?.name || '알 수 없는 위치', kind: '인물', subject: title };
    }
    const event = map.events.find(e => e.id === id);
    const loc = map.locations.find(l => l.id === event?.locationId);
    return { title: event?.title || '선택한 사건', locationName: loc?.name || '알 수 없는 위치', kind: '사건', subject: `${loc?.name || '알 수 없는 위치'}의 사건` };
}


function confirmManageAction(type, id, action) {
    const info = getManageTargetInfo(type, id);
    const charName = getCurrentCharacterName();
    const userName = getCurrentUserName();
    const subject = info.subject || info.title;
    const infoText = type === 'tracked'
        ? '이 인물의 최근 동선과 현재 위치 정보가 다음 응답의 배경으로 주입됩니다.'
        : info.kind === '발견'
            ? '이 발견의 대상, 현재 상태, 다음에 달라질 점이 다음 응답의 배경에 반영됩니다.'
        : info.kind === '인물'
            ? '이 인물의 현재 상태, 행동, 생각 정보가 주입됩니다.'
            : info.kind === '장소'
            ? '장소의 분위기, 인물, 사건 정보가 주입됩니다.'
            : '퀘스트가 벌어지는 위치의 분위기, 인물, 퀘스트 정보가 주입됩니다.';
    const injectQuestion = info.kind === '발견'
        ? '이 발견을 반영할까요?'
        : info.kind === '장소'
        ? '장소 정보를 반영할까요? 연결된 퀘스트는 다음 단계에서 따로 선택합니다.'
        : info.kind === '사건'
            ? '퀘스트만 반영할까요?'
            : '이 정보를 반영할까요?';
    const charQuestion = info.kind === '발견'
        ? `이 발견을 ${charName}이(가) 먼저 눈치채도록 반영할까요?`
        : info.kind === '장소'
        ? `장소 정보를 ${charName}이(가) 먼저 눈치채도록 반영할까요? 연결된 퀘스트는 따로 선택합니다.`
        : info.kind === '사건'
            ? `퀘스트만 ${charName}이(가) 먼저 눈치채도록 반영할까요?`
            : `이 정보를 ${charName}이(가) 먼저 눈치채도록 반영할까요?`;
    const userQuestion = info.kind === '발견'
        ? `이 발견을 ${userName}이(가) 먼저 눈치챌 수 있도록 반영할까요?`
        : info.kind === '장소'
        ? `장소 정보를 ${userName}이(가) 먼저 눈치챌 수 있도록 반영할까요? 연결된 퀘스트는 따로 선택합니다.`
        : info.kind === '사건'
            ? `퀘스트만 ${userName}이(가) 먼저 눈치챌 수 있도록 반영할까요?`
            : `이 정보를 ${userName}이(가) 먼저 눈치챌 수 있도록 반영할까요?`;
    const messages = {
        hold: `${subject}을(를) 수첩에 기록합니다.\n롤플에는 바로 반영되지 않고 나중에 다시 반영할 수 있도록 남습니다.\n\n계속 진행할까요?`,
        inject: `${infoText}\n\n${injectQuestion}`,
        char: `${infoText}\n\n${charQuestion}`,
        user: `${infoText}\n\n${userQuestion}`,
        remove: `${info.title}의 주입 설정만 삭제합니다.\n지도에 표시된 장소, 인물, 퀘스트, 발견 자체는 사라지지 않습니다.\n\n삭제할까요?`,
    };
    const labels = isKoreanMapLocale()
        ? { hold: '수집', inject: '반영', char: '반영', user: '반영', remove: '반영 해제' }
        : { hold: localizeMapUiText('수집'), inject: localizeMapUiText('반영'), char: localizeMapUiText('반영'), user: localizeMapUiText('반영'), remove: mapUiFormat('removeApplication') };
    const options = { title: info.title, confirmLabel: labels[action] };
    if (isKoreanMapLocale()) return askMapConfirmation(messages[action] || `${info.title} 항목을 처리할까요?`, options);
    const localizedMessages = {
        hold: mapUiFormat('hold', subject),
        inject: mapUiFormat('inject'),
        char: mapUiFormat('notice', info.title, charName),
        user: mapUiFormat('notice', info.title, userName),
        remove: mapUiFormat('remove'),
    };
    return askMapConfirmation(localizedMessages[action] || mapUiFormat('manage', info.title), options);
}

async function handleManageAction(type, id, action, directQuestView = null) {
    const memory = ensureMemory();
    const map = memory.map;
    if (!map) return;
    const isTargetCurrent = () => getExistingMemory() === memory && memory.map === map;
    if (!await confirmManageAction(type, id, action) || !isTargetCurrent()) return;
    const shouldReturnToNotebook = Boolean(document.querySelector('.mma-notebook-panel'));
    const existingManagedLocation = type === 'managed'
        ? memory.managedItems.find(item => item.id === id && item.type === 'location')
        : null;
    const chosenLocationId = type === 'location' ? id : existingManagedLocation?.locationId;
    const linkedQuests = chosenLocationId
        ? (map.events || []).filter(event => event.locationId === chosenLocationId && event.status !== 'ignored')
        : [];
    const availableQuestCount = linkedQuests.length || (existingManagedLocation?.eventSnapshots || []).length;
    let includeLinkedQuests = false;
    if (action !== 'remove' && availableQuestCount > 0) {
        const korean = isKoreanMapLocale();
        const choice = await askMapConfirmation(korean
            ? `이 장소의 퀘스트 ${availableQuestCount}개도 함께 ${action === 'hold' ? '수집' : '반영'}할까요?`
            : mapUiFormat('includeQuests', availableQuestCount), {
            title: mapUiFormat('linkedQuests'),
            confirmLabel: mapUiFormat('locationAndQuests'),
            cancelLabel: mapUiFormat('locationOnly'),
        });
        if (choice === null || !isTargetCurrent()) return;
        includeLinkedQuests = choice;
    }

    if (type === 'managed') {
        const item = memory.managedItems.find(x => x.id === id);
        if (!item) return;
        if (action === 'remove') {
            memory.managedItems = memory.managedItems.filter(x => x.id !== id);
            markMapEventStatus(item.sourceId || '', 'available');
        } else {
            if (item.type === 'location') {
                const live = map.locations.find(location => location.id === item.locationId);
                const stored = (item.eventSnapshots || []);
                const events = linkedQuests.length ? linkedQuests : stored;
                const visibleQuestSnapshots = includeLinkedQuests ? events.map(event => ({
                    title: event.title,
                    summary: event.summary,
                    details: event.details,
                    reward: event.reward,
                    injectionText: event.injectionText,
                })) : [];
                item.eventSnapshots = visibleQuestSnapshots;
                item.includeLinkedQuests = visibleQuestSnapshots.length > 0;
                const locationData = live || {
                    name: item.locationName,
                    situation: item.summary,
                    details: item.details,
                    present: item.present || [],
                    clues: item.clues || [],
                };
                item.englishContext = item.includeLinkedQuests
                    ? (live?.injectionText || buildLocationContextFallback(locationData, visibleQuestSnapshots))
                    : buildLocationOnlyContextFallback(locationData);
            }
            item.status = actionToStatus(action);
            item.updatedAt = nowStamp();
            markMapEventStatus(item.sourceId || '', item.status);
        }
    } else {
        const item = snapshotManagedItem(type, id, actionToStatus(action), { includeLinkedQuests });
        if (!item) return;
        if (action === 'remove') {
            removeManagedBySource(item.sourceId);
            markMapEventStatus(item.sourceId, 'available');
        } else {
            if (type === 'recommendation' && action === 'hold') {
                const rec = (memory.recommendations || []).find(x => x.id === id);
                if (rec) rec.collected = true;
            }
            upsertManagedItem(item);
            markMapEventStatus(item.sourceId, item.status);
            if (type === 'discovery') {
                const discovery = (memory.discoveries || []).find(entry => entry.id === id);
                updateDiscoveryHistoryOutcome(memory, discovery, item.status);
            }
        }
    }

    if (!await saveMemory(memory) || !isTargetCurrent()) return;
    syncExtensionPrompt();
    if (!isMapOverlayVisible()) return;
    refreshMapCanvasMarkers(memory);
    if (directQuestView) {
        const panel = document.getElementById('mma-side-panel');
        const activeView = panel?.firstElementChild;
        const view = directQuestView.dataset.mmaDirectQuests;
        const locationId = directQuestView.dataset.mmaLocationId;
        if (activeView?.dataset.mmaDirectQuests !== view || activeView.dataset.mmaLocationId !== locationId) return;
        const restoreFocus = activeView.contains(document.activeElement);
        if (view === 'all') renderAllQuests(memory);
        else renderLocationPanel(locationId, memory);
        if (restoreFocus && !activeView.isConnected) {
            const targets = panel.querySelectorAll(`[data-type="event"][data-id="${CSS.escape(String(id))}"]`);
            const button = [...targets].find(element => element.dataset.eventAction === action) || targets[0];
            button?.focus({ preventScroll: true });
        }
        return;
    }
    if (shouldReturnToNotebook) {
        renderNotebookPanel();
    } else if (type === 'managed') {
        renderActionPanel(null, true);
    } else if (type === 'footstep') {
        renderFootstepPanel(id);
    } else if (type === 'recommendation' || type === 'tracked') {
        renderNotebookPanel();
    } else if (type === 'discovery') {
        renderDiscoveryPanel(id);
    } else {
        renderActionPanel(type === 'event' ? map.events.find(e => e.id === id)?.locationId : (type === 'location' ? id : null), false);
    }
}

function actionToStatus(action) {
    return {
        hold: 'held',
        inject: 'injected',
        char: 'char_notice',
        user: 'user_notice',
        remove: 'ignored',
    }[action] || 'held';
}

function snapshotManagedItem(type, id, status, options = {}) {
    const memory = ensureMemory();
    const map = memory.map;
    if (!map) return null;
    if (type === 'location') {
        const loc = map.locations.find(l => l.id === id);
        if (!loc) return null;
        const events = options.includeLinkedQuests === true
            ? (map.events || []).filter(e => e.locationId === loc.id && e.status !== 'ignored')
            : [];
        return {
            id: `location:${loc.id}`,
            sourceId: `location:${loc.id}`,
            type: 'location',
            status,
            title: `${loc.name} 전체`,
            locationId: loc.id,
            locationName: loc.name,
            summary: loc.situation,
            details: loc.details,
            present: [...loc.present],
            clues: [...loc.clues],
            eventSnapshots: events.map(e => ({ title: e.title, summary: e.summary, details: e.details, reward: e.reward, injectionText: e.injectionText })),
            includeLinkedQuests: events.length > 0,
            englishContext: events.length ? (loc.injectionText || buildLocationContextFallback(loc, events)) : buildLocationOnlyContextFallback(loc),
            createdAt: nowStamp(),
            updatedAt: nowStamp(),
        };
    }
    if (type === 'event') {
        const event = map.events.find(e => e.id === id);
        if (!event) return null;
        const loc = map.locations.find(l => l.id === event.locationId);
        return {
            id: `event:${event.id}`,
            sourceId: `event:${event.id}`,
            type: 'event',
            status,
            title: event.title,
            locationId: event.locationId,
            locationName: loc?.name || '알 수 없는 위치',
            summary: event.summary,
            details: event.details,
            reward: event.reward,
            injectionText: event.injectionText,
            situation: loc?.situation || '',
            present: loc ? [...loc.present] : [],
            clues: loc ? [...loc.clues] : [],
            eventSnapshots: [],
            englishContext: event.injectionText || buildEventContextFallback(event, loc),
            createdAt: nowStamp(),
            updatedAt: nowStamp(),
        };
    }
    if (type === 'discovery') {
        const item = (memory.discoveries || []).find(entry => entry.id === id);
        if (!item) return null;
        return {
            id: `discovery:${item.id}`,
            sourceId: `discovery:${item.id}`,
            type: 'discovery',
            status,
            title: item.title,
            locationId: item.locationId,
            locationName: item.locationName,
            summary: item.observation || item.body || item.summary || '',
            details: [
                `대상: ${item.focus || item.title}${item.focusContext ? ` — ${item.focusContext}` : ''}`,
                item.stakes ? `이대로 두면: ${item.stakes}` : '',
                item.interactions?.length ? `해볼 수 있는 일: ${item.interactions.join(' / ')}` : '',
            ].filter(Boolean).join('\n'),
            present: [...(item.participants || [])],
            clues: [],
            eventSnapshots: [],
            contextText: buildDiscoveryContext(item),
            fingerprint: item.fingerprint,
            category: item.category,
            emoji: item.emoji,
            focus: item.focus || item.title,
            focusContext: item.focusContext || '',
            observation: item.observation || item.body || item.summary || '',
            stakes: item.stakes || '',
            interactions: [...(item.interactions || [])],
            sourceAnchors: [...(item.sourceAnchors || item.anchors || [])],
            evidenceLevel: normalizeDiscoveryEvidence(item.evidenceLevel),
            createdAt: nowStamp(),
            updatedAt: nowStamp(),
        };
    }
    if (type === 'recommendation') {
        const rec = (memory.recommendations || []).find(x => x.id === id);
        if (!rec) return null;
        return {
            id: `recommendation:${rec.id}`,
            sourceId: `recommendation:${rec.id}`,
            type: 'recommendation',
            status,
            title: rec.title,
            locationId: '',
            locationName: getRecommendationLocationLabel(rec),
            summary: rec.shortReview || rec.whyFits || '',
            details: `유명한 이유: ${rec.famousFor || ''}\n시그니처: ${rec.signature || ''}\n추천 이유: ${rec.whyFits || ''}\n예상 시나리오: ${rec.sceneHook || ''}\n추가 장면: ${(rec.possibleScenes || []).join(' / ')}\n상세: ${rec.details || ''}`,
            present: [],
            clues: [rec.sceneHook, rec.whyFits].filter(Boolean),
            eventSnapshots: [],
            englishContext: rec.injectionText || `Use this recommended place as a possible roleplay destination: ${rec.title} at ${getRecommendationLocationLabel(rec)}. ${rec.sceneHook || rec.whyFits || ''} Do not mention the map UI.`,
            createdAt: nowStamp(),
            updatedAt: nowStamp(),
        };
    }
    if (type === 'tracked') {
        const tracked = memory.trackedPeople?.[id];
        if (!tracked) return null;
        return {
            id: `tracked:${id}`,
            sourceId: `tracked:${id}`,
            type: 'tracked',
            status,
            title: `${tracked.name || '추적 중인 인물'}의 동선`,
            locationId: '',
            locationName: tracked.lastLocation || '위치 신호 흐림',
            summary: tracked.summary || tracked.lastActivity || '추적 중인 인물의 최근 동선이 기록되어 있다.',
            details: `현재 위치: ${tracked.lastLocation || '위치 신호 흐림'}\n현재 행동: ${tracked.lastActivity || '불명'}\n추적 반응: ${tracked.trackerReaction || '불명'}\n신뢰도: ${tracked.confidence || '불명'}\n최근 동선: ${(tracked.history || []).map(h => `${h.at || ''} ${h.location || ''} ${h.activity || ''}`).join(' / ')}`,
            present: [tracked.name].filter(Boolean),
            clues: [...(tracked.hooks || []), tracked.trackerReaction].filter(Boolean).slice(0, 8),
            eventSnapshots: [],
            englishContext: tracked.injectionText || `Use the tracked movement as background context. ${tracked.name || 'The tracked person'} is currently estimated near ${tracked.lastLocation || 'an unclear location'}. Their current activity: ${tracked.lastActivity || tracked.summary || 'unclear'}. Tracker reaction: ${tracked.trackerReaction || 'unclear'}. Integrate this naturally into the next roleplay response without mentioning the tracker UI.`,
            createdAt: nowStamp(),
            updatedAt: nowStamp(),
        };
    }
    if (type === 'footstep') {
        const footstep = map.footsteps?.find(fp => fp.id === id);
        const profile = memory.footstepProfiles?.[id];
        if (!footstep || !profile) return null;
        const loc = map.locations.find(l => l.id === footstep.locationId);
        return {
            id: `footstep:${footstep.id}`,
            sourceId: `footstep:${footstep.id}`,
            type: 'footstep',
            status,
            title: `${profile.name}의 현재 상태`,
            locationId: footstep.locationId,
            locationName: profile.currentLocation || loc?.name || '알 수 없는 위치',
            summary: profile.currentActivity,
            details: `인물 정보: ${profile.characterInfo}
현재 기분: ${profile.currentMood}
유저와의 관계 및 친밀도: ${profile.relationshipWithUser}
가장 최근 마주친 순간: ${profile.lastEncounterWithUser}
현재 해야 하는 일: ${profile.currentTask}
생각: ${profile.thoughts}
인벤토리: ${(profile.pocketContents || []).join(', ')}`,
            present: [profile.name],
            clues: [...(profile.hooks || []), ...(profile.pocketContents || []).map(x => `소지품: ${x}`)].slice(0, 8),
            eventSnapshots: [],
            englishContext: profile.injectionText || buildFootstepContextFallback(profile, loc),
            createdAt: nowStamp(),
            updatedAt: nowStamp(),
        };
    }
    return null;
}

function upsertManagedItem(item) {
    const memory = ensureMemory();
    const index = memory.managedItems.findIndex(x => x.id === item.id || x.sourceId === item.sourceId);
    if (index >= 0) {
        memory.managedItems[index] = { ...memory.managedItems[index], ...item, createdAt: memory.managedItems[index].createdAt || item.createdAt, updatedAt: nowStamp() };
    } else {
        memory.managedItems.unshift(item);
    }
    memory.managedItems = memory.managedItems.filter(x => x.status !== 'ignored');
}

function removeManagedBySource(sourceId) {
    const memory = ensureMemory();
    memory.managedItems = memory.managedItems.filter(item => item.sourceId !== sourceId);
}

function markMapEventStatus(sourceId, status) {
    if (!sourceId.startsWith('event:')) return;
    const memory = ensureMemory();
    const eventId = sourceId.slice('event:'.length);
    const event = memory.map?.events.find(e => e.id === eventId);
    if (event) event.status = status;
}

function buildLocationOnlyContextFallback(loc) {
    const people = (loc.present || []).join(', ');
    const clues = (loc.clues || []).join('; ');
    return `Selected map location: ${loc.name}. Current atmosphere and situation: ${loc.situation} Additional observation: ${loc.details || ''} People present or nearby: ${people || 'not clearly identified'}. Notable clues: ${clues || 'none specified'}. This selection includes the place only; it does not select or activate any linked quest. Use the setting as background when the roleplay naturally reaches this location. Do not force the user's actions or mention the map UI.`;
}

function buildLocationContextFallback(loc, events = []) {
    const people = (loc.present || []).join(', ');
    const clues = (loc.clues || []).join('; ');
    const eventText = (events || []).map(e => `${e.title}: ${e.summary}`).join(' / ');
    return `Selected map location: ${loc.name}. Current atmosphere and situation: ${loc.situation} Additional observation: ${loc.details || ''} People present or nearby: ${people || 'not clearly identified'}. Notable clues: ${clues || 'none specified'}. Related hooks or events: ${eventText || 'none specified'}. When the roleplay scene is at, approaching, or naturally arrives at this location, allow fitting related quests to become playable scenes through observable dialogue, action, interruption, or discovery. Do not force the user to travel, speak, accept a quest, or take a specific action. Do not mention the map UI.`;
}

function buildEventContextFallback(event, loc) {
    const reward = event?.reward ? ` Potential reward after the quest is resolved in roleplay: ${event.reward}. Selection does not grant it. Honor it only after its terms are fulfilled in play.` : '';
    return `Selected map event: ${event.title}. Location: ${loc?.name || 'unknown'}. Location atmosphere: ${loc?.situation || ''} People present or nearby: ${(loc?.present || []).join(', ') || 'not clearly identified'}. Event details: ${event.summary} ${event.details || ''}. When the roleplay scene is at, approaching, or naturally arrives at this location, treat this selected quest as an active scene opportunity: let it begin through observable dialogue, action, interruption, or discovery involving the relevant people. Keep it unresolved until roleplay actions address it. Do not force the user to travel, speak, accept the quest, or take a specific action.${reward} Do not mention the map UI.`;
}

function buildFootstepContextFallback(profile, loc) {
    return `Selected map footstep status: ${profile.name}. Character info: ${profile.characterInfo || 'unknown'}. Current location: ${profile.currentLocation || loc?.name || 'unknown'}. Current mood: ${profile.currentMood}. Current activity: ${profile.currentActivity}. Relationship and closeness with the user: ${profile.relationshipWithUser}. Most recent encounter with the user: ${profile.lastEncounterWithUser || 'unknown'}. Current task: ${profile.currentTask}. Current thoughts: ${profile.thoughts}. Inventory items in their bag, pockets, on their person, or in their hands: ${(profile.pocketContents || []).join(', ') || 'unknown'}. Integrate this naturally as background context without mentioning the map UI.`;
}

function buildDiscoveryContext(item) {
    const focus = item.focus || item.title || 'an identified discovery';
    const focusContext = item.focusContext || '';
    const observation = item.observation || item.body || item.summary || '';
    const stakes = item.stakes || '';
    const interactions = uniqueStrings(item.interactions || [], 3);
    const sourceAnchors = uniqueStrings(item.sourceAnchors || item.anchors || [], 4);
    return `Selected map discovery: ${item.title}
Location: ${item.locationName}
Focus: ${focus}${focusContext ? ` — ${focusContext}` : ''}
People present: ${(item.participants || item.present || []).join(', ')}
What is currently observable: ${observation}
If nobody intervenes, what changes next: ${stakes}
Possible ways characters may engage: ${interactions.join(' / ')}
Continuity basis: ${sourceAnchors.join(' / ')}
Evidence status: ${normalizeDiscoveryEvidence(item.evidenceLevel)}. Treat inferred facts as provisional, and rumors as second-hand claims rather than settled truth.

Maintain this as a current world state at the stated location. When the roleplay reaches this location or naturally connects to its focus, make the observable state available through concrete action, sound, dialogue, movement, or physical detail. Let the state develop from the characters' actual responses, using the listed interactions as possibilities.`;
}

function buildActiveInjectionSummary() {
    const active = getActiveInjectionItems();
    if (!active.length) return '';
    return active.map(item => `${statusLabel(item.status)} · ${item.title} @ ${item.locationName}`).join('\n');
}

function getActiveInjectionItems(memory = null) {
    const target = memory || ensureMemory();
    return (target.managedItems || []).filter(item => ['injected', 'char_notice', 'user_notice'].includes(item.status));
}

function getManagedPanelItems(memory = ensureMemory()) {
    return (memory.managedItems || []).filter(item => ['held', 'injected', 'char_notice', 'user_notice'].includes(item.status));
}

function buildExtensionPrompt(memory = null) {
    const active = getActiveInjectionItems(memory);
    if (!active.length) return '';
    const userName = getCurrentUserName();
    const charName = getCurrentCharacterName();
    const lines = active.map((item, index) => {
        const mode = item.status === 'char_notice'
            ? `${charName} should notice or react to this map context first if it fits the scene.`
            : item.status === 'user_notice'
                ? `Show ${userName} a perceivable cue first. Leave their notice, response, and action open. Give NPCs no first explanation unless the user explicitly asked.`
                : 'Let this selected map context subtly influence the next response and future responses until removed.';
        if (item.type === 'discovery') {
            const context = item.contextText || buildDiscoveryContext(item);
            return `${index + 1}. ${context}\n\nMode: ${mode}`;
        }
        const people = (item.present || []).length ? `People present or nearby: ${(item.present || []).join(', ')}.` : '';
        const clues = (item.clues || []).length ? `Notable clues: ${(item.clues || []).join('; ')}.` : '';
        const events = (item.eventSnapshots || []).length ? `Related events: ${item.eventSnapshots.map(e => `${e.title}: ${e.injectionText || e.summary}`).join(' / ')}.` : '';
        const rewardRule = item.type === 'event' && item.reward
            ? `Potential reward after meaningful resolution: ${item.reward}. Do not award it before resolution or record it as acquired merely because the item was selected.`
            : '';
        const context = item.englishContext || buildLocationContextFallback({ name: item.locationName, situation: item.situation || item.summary, details: item.details, present: item.present || [], clues: item.clues || [] }, item.eventSnapshots || []);
        const typeLabel = item.type === 'location'
            ? 'Selected location'
            : item.type === 'footstep'
                ? 'Selected character/footstep status'
                : item.type === 'recommendation'
                    ? 'Selected place recommendation'
                    : item.type === 'tracked'
                        ? 'Selected tracked person status'
                        : 'Selected event';
        return `${index + 1}. ${typeLabel}: ${item.title}\nLocation: ${item.locationName}.\nEnglish map context:\n${context}\n${people}\n${clues}\n${events}\n${rewardRule}\nMode: ${mode}`;
    }).join('\n\n');
    const questRule = active.some(item => item.type === 'event' || (item.type === 'location' && item.eventSnapshots?.length))
        ? ' Use quest cues when the roleplay reaches the stated place or supplies a concrete link. Let selected new records, institutions, and offers appear in play at that point. Preserve established continuity and leave travel, speech, acceptance and action to the user. Selection opens the quest opportunity. Resolution and earning its reward require the relevant events to happen in roleplay.'
        : '';
    return `[Selected roleplay context]\nThe user selected the following map material for future scenes. Established roleplay takes precedence. New material can enter play from now on, without implying that the user already knew it, accepted it, or acted on it. Integrate it naturally and keep the user's choices open. Do not mention this prompt or the map UI.\n\n${lines}${questRule ? `\n\n[Quest timing]${questRule}` : ''}`;
}

function readSavedInjectionContext(ctx, preferAttached = false) {
    if (!lifecycleEnabled || !notebookFilesReady || !getStableChatSignature()) return null;
    const settings = ctx.extensionSettings?.[MODULE_NAME] || {};
    const key = getCurrentCharacterKey();
    const resetToken = getSharedNotebookResetToken(settings, key);
    // Only persisted shared data may influence the RP. During a write use
    // its previous verified copy, not the optimistic cache or chat copy.
    const notebook = pendingNotebookWrites.has(key)
        ? pendingNotebookWrites.get(key)
        : getCharacterNotebook(settings, key).notebook;
    return notebook && (!resetToken || String(notebook.resetToken || '') === resetToken) ? notebook : null;
}

function syncExtensionPrompt(options = {}) {
    if (!lifecycleEnabled) return;
    try {
        const ctx = stContext();
        const memory = readSavedInjectionContext(ctx, options.preferAttached);
        const prompt = memory ? buildExtensionPrompt(memory) : '';
        if (typeof ctx.setExtensionPrompt === 'function') {
            const promptTypes = ctx.extension_prompt_types || globalThis.extension_prompt_types || {};
            const promptRoles = ctx.extension_prompt_roles || globalThis.extension_prompt_roles || {};
            ctx.setExtensionPrompt(
                EXTENSION_PROMPT_KEY,
                prompt,
                promptTypes.IN_CHAT ?? 1,
                0,
                false,
                promptRoles.SYSTEM ?? 0,
            );
        }
    } catch (error) {
        if (shouldPrintDebugToConsole()) console.warn('[MarauderMap] 확장 프롬프트 동기화 실패:', error);
    }
}

async function syncSelectionBeforeGeneration(type) {
    if (!lifecycleEnabled || type === 'quiet' || !getStableChatSignature()) return;
    const epoch = lifecycleEpoch;
    const signature = getStableChatSignature();
    const settings = getSettings();
    if (!notebookFilesReady && !settings.notebookStorage?.format
        && !Object.keys(settings.characterNotebooks || {}).length && !getExistingMemory()) return;
    try { await ensureNotebookStorage(getCurrentCharacterKey()); } catch { /* fail closed */ }
    if (lifecycleEnabled && epoch === lifecycleEpoch && signature === getStableChatSignature()) syncExtensionPrompt({createMemory:false});
}

function renderMemoryPanel() {
    if (!isMapOverlayVisible()) return;
    const panel = document.getElementById('mma-side-panel');
    if (!panel) return;
    syncQuestViewButton(false);
    const memory = ensureMemory();
    const map = memory.map;
    const locations = map?.locations || [];
    const events = map?.events || [];
    const managed = (memory.managedItems || []).filter(item => item.status !== 'ignored');
    const activeCount = getActiveInjectionItems(memory).length;
    const discoveryCount = (memory.discoveries || []).length;
    panel.innerHTML = `
        <div class="mma-memory-panel">
            <header class="mma-place-header">
                <div><span class="mma-place-icon">${mapControlIcon('brain')}</span><strong>지도 메모리</strong></div>
                <button aria-label="위치 카드로 돌아가기" title="위치 카드로 돌아가기" data-action="back">${mapControlIcon('reply', '↩')}</button>
            </header>
            <section class="mma-info-block">
                <h4>📜</h4>
                <p><b>현재 지도:</b> ${escapeHtml(map?.regionName || '없음')}</p>
                <p><b>생성 시각:</b> ${escapeHtml(memory.generatedAt || '아직 없음')}</p>
                <p><b>현재 위치:</b> ${escapeHtml(locations.find(l => l.id === map?.currentLocationId)?.name || '알 수 없음')}</p>
                <p><b>주변 발견:</b> ${discoveryCount}개</p>
                <p><b>저장된 반영 데이터:</b> ${managed.length}개 · <b>활성:</b> ${activeCount}개</p>
            </section>
            <section class="mma-info-block">
                <h4>📍</h4>
                <ul>${locations.map(l => `<li>${escapeHtml(l.icon || '📍')} ${escapeHtml(l.name)}</li>`).join('') || '<li>기록된 위치 없음</li>'}</ul>
            </section>
            <section class="mma-info-block">
                <h4>✨</h4>
                <ul>${events.map(e => `<li><span class="mma-status ${escapeHtml(e.status)}">${statusLabel(e.status)}</span> ${escapeHtml(e.title)} — ${escapeHtml(stripLong(e.summary, 120))}</li>`).join('') || '<li>기록된 사건 없음</li>'}</ul>
            </section>
            <section class="mma-info-block">
                <h4>🪄</h4>
                <ul>${managed.map(item => `<li><span class="mma-status ${escapeHtml(item.status)}">${statusLabel(item.status)}</span> ${escapeHtml(item.title)} <small>(${escapeHtml(item.locationName || '')})</small></li>`).join('') || '<li>반영 중인 항목 없음</li>'}</ul>
            </section>
        </div>
    `;
    panel.querySelector('[data-action="back"]')?.addEventListener('click', () => renderLocationPanel(memory.selectedLocationId));
}

function summarizeMapMemory(memory) {
    const map = memory.map;
    if (!map) return '지도 메모리 없음';
    const locations = map.locations.map(l => `- ${l.name}: ${stripLong(l.situation, 260)}`).join('\n');
    const events = map.events.map(e => `- [${e.status}] ${e.title}: ${stripLong(e.summary, 220)}`).join('\n');
    const managed = (memory.managedItems || []).map(item => `- [${item.status}] ${item.title} @ ${item.locationName}`).join('\n');
    return `구역: ${map.regionName}\n현재 위치: ${map.currentLocationId}\n위치들:\n${locations}\n사건들:\n${events}\n반영:\n${managed || '(없음)'}`;
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function getStoredCharacterNotebookEntries() {
    const settings = getSettings();
    const notebooks = getNotebookStore(settings);
    if (!notebooks || typeof notebooks !== 'object' || Array.isArray(notebooks)) return [];

    const context = safeContext();
    const currentKey = getCurrentCharacterKey();
    const identities = knownNotebookIdentities(context);
    const namesByKey = new Map();
    const characters = Array.isArray(context?.characters) ? context.characters : [];
    characters.forEach((character, index) => {
        const key = getCharacterKeyForRecord(character, `character-${index}`);
        if (!namesByKey.has(key)) namesByKey.set(key, String(character?.name || `캐릭터 ${index + 1}`));
    });
    if (!namesByKey.has(currentKey)) {
        const currentName = String(getCurrentCharacterName() || '').trim();
        if (currentName && currentName !== '{{char}}') namesByKey.set(currentKey, currentName);
    }

    const ownerCounts = new Map();
    for (const item of identities) ownerCounts.set(item.legacy, (ownerCounts.get(item.legacy) || 0) + 1);
    const quarantined = new Set(notebookFileIndex?.ambiguousLegacyKeys || []);
    const archived = new Set(identities.filter(item => !quarantined.has(item.legacy) && ownerCounts.get(item.legacy) === 1 && Object.hasOwn(notebooks,item.key)).map(item=>item.legacy));
    return Object.keys(notebooks).filter(key => !archived.has(key) && notebookHasData(notebooks[key])).map(key => {
        const matchedName = namesByKey.get(key) || '';
        const isCurrent = key === currentKey;
        return {
            key,
            isCurrent,
            matched: Boolean(matchedName),
            label: matchedName
                ? `${matchedName}${isCurrent ? ' (현재 캐릭터)' : ''}`
                : `[미매칭 저장 데이터] ${key}`,
        };
    }).sort((left, right) => {
        if (left.isCurrent !== right.isCurrent) return left.isCurrent ? -1 : 1;
        if (left.matched !== right.matched) return left.matched ? -1 : 1;
        return left.label.localeCompare(right.label, 'ko');
    });
}

async function resetStoredCharacterNotebook(key) {
    if (!lifecycleEnabled || !key || resettingNotebookKeys.has(key)) return false;
    const epoch = lifecycleEpoch;
    resettingNotebookKeys.add(key);
    try {
        await saveMemoryQueue;
        await ensureNotebookStorage(key);
        if (!lifecycleEnabled || lifecycleEpoch !== epoch) return false;
        const settings = getSettings();
        const notebooks = getNotebookStore(settings);
        if (!notebooks || typeof notebooks !== 'object' || Array.isArray(notebooks) || !notebookHasData(notebooks[key])) {
            toast('선택한 캐릭터의 저장 데이터를 찾지 못했습니다. 목록을 다시 열어 주세요.', 'warning');
            return false;
        }
        if (key === getCurrentCharacterKey()) {
            activeMapConfirmation?.();
            cancelActiveMapGeneration('shared notebook reset');
            cancelAuxiliaryJobs('shared notebook reset');
        }
        const resetToken = createSharedNotebookResetToken();
        if (!settings.characterNotebookResets || typeof settings.characterNotebookResets !== 'object' || Array.isArray(settings.characterNotebookResets)) settings.characterNotebookResets = {};
        const empty = {...createEmptyNotebook(),resetToken};
        const revision = await writeNotebookSnapshot(key,empty,notebookFileRevisions[key] || 0,stContext(),{
            recoverable:true, expectedNotebook:notebooks[key], onRecovery:path=>pushDebugLog('notebook.recovery.saved','Verified recovery file: '+path),
        });
        notebookFileRevisions[key] = revision;
        notebookFiles[key] = empty;
        settings.characterNotebookResets[key] = resetToken;
        await saveSillyTavernSettings();
        // Re-evaluate after every server await. Reset the chosen owner only,
        // even if the user opened another chat in the meantime.
        const isCurrentCharacter = key === getCurrentCharacterKey();
        if (lifecycleEnabled && lifecycleEpoch === epoch && isCurrentCharacter) {
            activeMapConfirmation?.();
            cancelActiveMapGeneration('shared notebook reset');
            cancelAuxiliaryJobs('shared notebook reset');
            const context = safeContext();
            const previousMemory = getExistingMemory();
            if (context?.chatMetadata && previousMemory) {
                const memory = clone(previousMemory);
                clearSharedNotebookData(memory);
                memory.sharedNotebookKey = key;
                memory.sharedNotebookResetAt = resetToken;
                context.chatMetadata[METADATA_KEY] = memory;
                attachedNotebookMemories.add(memory);
                attachedNotebookFingerprints.set(memory, sharedNotebookFingerprint(memory));
                resettingNotebookKeys.delete(key);
                syncExtensionPrompt({createMemory:false});
                if (isMapOverlayVisible()) renderMapView();
                if (!await saveMemory(memory)) return false;
            } else syncExtensionPrompt({createMemory:false});
        }
        if (lifecycleEnabled && lifecycleEpoch === epoch) {
            pushDebugLog('notebook.reset.success','선택한 캐릭터의 공용 지도 데이터를 초기화했습니다.',{key,currentCharacter:isCurrentCharacter});
            toast('선택한 캐릭터의 공용 지도 데이터를 초기화했습니다.','success');
        }
        return true;
    } finally {
        resettingNotebookKeys.delete(key);
    }
}

async function openStoredCharacterNotebookResetPopup() {
    const epoch = lifecycleEpoch;
    let closed = false, ready = false;
    const content = document.createElement('div');
    const question = document.createElement('strong');
    question.textContent = '어떤 캐릭터의 공용 지도 데이터를 초기화할까요?';
    const explanation = document.createElement('p');
    explanation.textContent = '수첩·RP 반영 항목·발자국 상세·추적 인물·장소 추천·인물 검색 기록이 삭제됩니다. 각 채팅의 현재 지도·직전 지도·발견 기록은 유지됩니다.';
    const select = document.createElement('select');
    select.className = 'text_pole';
    select.setAttribute('aria-label', '초기화할 캐릭터');
    select.style.width = '100%';
    select.style.maxWidth = '100%';
    select.style.boxSizing = 'border-box';
    select.disabled = true;
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = localizeMapUiText('공용 수첩 저장소 확인 중...');
    const warning = document.createElement('p');
    warning.textContent = '다른 기기의 SillyTavern을 닫거나 새로고침한 뒤 진행해 주세요.';
    content.append(question, explanation, select, status, warning);

    // This single confirmation popup contains both the real stored-key select
    // and the complete deletion warning; no second confirmation is shown.
    localizeMapUiTree(content);
    const popup = new Popup(content, POPUP_TYPE.CONFIRM, null, {
        okButton: localizeMapUiText('공용 데이터 초기화'),
        cancelButton: localizeMapUiText('취소'),
        leftAlign: true,
        onClosing: ({ result }) => result !== POPUP_RESULT.AFFIRMATIVE || ready,
    });
    const ok = popup.dlg.querySelector('.popup-button-ok');
    if (ok) ok.disabled = true;
    const shown = popup.show();
    void (async () => {
        try {
            await saveMemoryQueue;
            if (closed || !lifecycleEnabled || epoch !== lifecycleEpoch || !popup.dlg.open) return;
            await ensureNotebookStorage();
            if (closed || !lifecycleEnabled || epoch !== lifecycleEpoch || !popup.dlg.open) return;
            const entries = getStoredCharacterNotebookEntries();
            if (!entries.length) {
                status.textContent = localizeMapUiText('초기화할 공용 지도 저장 데이터가 없습니다.');
                return;
            }
            for (const entry of entries) {
                const option = document.createElement('option');
                option.value = entry.key;
                option.textContent = entry.label;
                option.selected = entry.isCurrent;
                select.appendChild(option);
            }
            select.disabled = false; ready = true; status.hidden = true;
            if (ok) ok.disabled = false;
        } catch (error) {
            if (!closed && popup.dlg.open) status.textContent = localizeMapUiText('공용 수첩 파일을 확인하지 못했습니다. 지도 데이터는 삭제되지 않았습니다.');
        }
    })();
    const result = await shown;
    closed = true;
    if (!lifecycleEnabled || lifecycleEpoch !== epoch || result !== POPUP_RESULT.AFFIRMATIVE) return;
    try { await resetStoredCharacterNotebook(String(select.value || '')); }
    catch (error) {
        pushDebugLog('notebook.reset.error', String(error?.message || error));
        if (lifecycleEnabled && epoch === lifecycleEpoch) toast('변경 내용을 저장하지 못했습니다. 다시 저장하거나 다른 기기의 변경을 확인해 주세요.', 'error');
    }
}

function setupExtensionButtonInSettings() {
    const settingsContainer = document.querySelector('#extensions_settings') || document.querySelector('#extensions_settings2');
    if (!settingsContainer || document.getElementById('mma-settings-block')) return;
    const settings = getSettings();
    const block = document.createElement('div');
    block.id = 'mma-settings-block';
    block.className = 'inline-drawer';
    block.innerHTML = `
        <div class="inline-drawer-toggle inline-drawer-header">
            <b><i class="fa-solid fa-map" aria-hidden="true"></i>&nbsp;&nbsp;지도</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content mma-settings-content" style="display:none;">
            <div class="mma-settings-inner">
            <div class="mma-settings-grid">
                <div class="mma-settings-field mma-settings-profile-field">
                    <label class="mma-settings-label" for="mma-connection-profile">연결 프로필</label>
                    <select id="mma-connection-profile" class="text_pole">
                        <option value="main">메인 API</option>
                    </select>
                    <p class="mma-settings-note">메인 API 외 별도 프로필 사용을 추천합니다.</p>
                </div>
                <div class="mma-settings-field mma-settings-theme-field">
                    <label class="mma-settings-label" for="mma-theme-setting">Theme</label>
                    <select id="mma-theme-setting" class="text_pole">
                        <option value="marauder" ${getThemeKey() === 'marauder' ? 'selected' : ''}>Marauder's Map (HP AU)</option>
                        <option value="modern" ${getThemeKey() === 'modern' ? 'selected' : ''}>S.H.I.E.L.D. Field Locator (MCU AU)</option>
                        <option value="around" ${getThemeKey() === 'around' ? 'selected' : ''}>Around</option>
                    </select>
                </div>
                <div class="mma-settings-field mma-settings-output-field">
                    <label class="mma-settings-label" for="mma-output-mode">출력 모드</label>
                    <select id="mma-output-mode" class="text_pole">
                        <option value="basic" ${getOutputModeKey() === 'basic' ? 'selected' : ''}>기본</option>
                        <option value="saver" ${getOutputModeKey() === 'saver' ? 'selected' : ''}>절약</option>
                    </select>
                </div>
                <div class="mma-settings-field mma-settings-font-field">
                    <label class="mma-settings-label" for="mma-font-scale">지도 글씨 크기</label>
                    <div class="mma-font-scale-row">
                        <input id="mma-font-scale" class="text_pole mma-font-scale-input" type="number" min="10" max="24" step="1" value="${normalizeFontScale(settings.fontScale)}">
                        <span id="mma-font-scale-value">px</span>
                    </div>
                </div>
                <div class="mma-settings-field mma-settings-cleanup-field">
                    <button id="mma-reset-character-notebook" type="button" class="menu_button">${mapControlIcon('broom')} 공용 지도 데이터 정리</button>
                    <p class="mma-settings-note">선택한 캐릭터의 공용 수첩 데이터만 정리합니다. 채팅별 지도는 유지됩니다.</p>
                </div>
                <button type="button" id="mma-settings-guide" class="menu_button menu_button_icon"><i class="fa-solid fa-circle-question" aria-hidden="true"></i></button>
                <div id="mma-settings-debug-panel" class="mma-settings-field"></div>
            </div>
            </div>
        </div>
    `;
    settingsContainer.appendChild(block);
    const guideButton = block.querySelector('#mma-settings-guide');
    if (guideButton) {
        guideButton.setAttribute('aria-label', guideButton.title = /^ko/i.test(getCurrentLocale()) ? '사용 안내' : 'User guide');
        const heading = block.querySelector('.mma-settings-profile-field > .mma-settings-label');
        if (heading) {
            const row = document.createElement('div');
            row.className = 'mma-settings-guide-header';
            row.style.cssText = 'display:flex;align-items:center;gap:4px;min-width:0;';
            heading.before(row);
            row.append(heading, guideButton);
        } else {
            block.querySelector('.mma-settings-inner')?.prepend(guideButton);
        }
        guideButton.style.cssText = 'flex:0 0 auto;margin-inline-start:auto;margin-block:0;padding:0;min-width:1.8em;width:1.8em;height:1.8em;border:0;background:transparent;box-shadow:none;';
        guideButton.onclick = event => { event.preventDefault(); event.stopPropagation(); return openQuickGuide('settings'); };
    }

    block.querySelector('#mma-theme-setting')?.addEventListener('change', (event) => {
        setTheme(event.target.value, false);
    });
    block.querySelector('#mma-output-mode')?.addEventListener('change', (event) => {
        settings.outputMode = normalizeOutputMode(event.target.value);
        event.target.value = settings.outputMode;
        saveSettings();
    });
    const fontScaleInput = block.querySelector('#mma-font-scale');
    const fontScaleValue = block.querySelector('#mma-font-scale-value');
    fontScaleInput?.addEventListener('input', (event) => {
        const value = normalizeFontScale(event.target.value);
        settings.fontScale = value;
        if (fontScaleValue) fontScaleValue.textContent = 'px';
        applyFontScale();
        saveSettings();
    });
    block.querySelector('#mma-connection-profile')?.addEventListener('change', (event) => {
        settings.connectionProfile = event.target.value || 'main';
        saveSettings();
    });
    typeof mountSlothDebugPanel !== "undefined" && mountSlothDebugPanel(block.querySelector('#mma-settings-debug-panel'), slothDebug, {getPopup:()=>({Popup,POPUP_TYPE}),getLocale:()=>getCurrentLocale()});
    block.querySelector('#mma-reset-character-notebook')?.addEventListener('click', openStoredCharacterNotebookResetPopup);
    // Local UI access only: no profile watcher, timer or chat work.
    block.querySelector('.inline-drawer-header')?.addEventListener('click', populateConnectionProfileSelect);
    const profileSelect = block.querySelector('#mma-connection-profile');
    profileSelect?.addEventListener('pointerdown', populateConnectionProfileSelect);
    profileSelect?.addEventListener('focus', populateConnectionProfileSelect);
    populateConnectionProfileSelect();
    // Settings are built once; profile options already localize at their source.
    localizeMapUiTree(block);
}

function populateConnectionProfileSelect() {
    const select = document.getElementById('mma-connection-profile');
    if (!select?.isConnected || !lifecycleEnabled) return;
    const settings = getSettings();
    const profiles = getSavedConnectionProfiles();
    const currentRaw = String(settings.connectionProfile || 'main');
    const legacyProfile = profiles.find(p => p.id === currentRaw) || profiles.find(p => p.name === currentRaw);
    const current = currentRaw === 'main' ? 'main' : (legacyProfile?.id || currentRaw);

    const rows = [['main', localizeMapUiText('메인 API')], ...profiles.map(profile => [profile.id, profile.name])];
    if (current !== 'main' && !rows.some(([id]) => id === current)) {
        rows.push([current, mapUiFormat('profileNotFound', currentRaw)]);
    }
    const unchanged = select.options.length === rows.length
        && rows.every(([id, name], index) => select.options[index].value === id && select.options[index].text === name);
    if (!unchanged) select.replaceChildren(...rows.map(([id, name]) => {
        const option = new Option(name, id);
        option.dataset.mmaNoTranslate = '';
        return option;
    }));
    if (select.value !== current) select.value = current;

    // Migrate a known legacy name to its ID in memory only. Never reset a
    // missing profile to the main API; its existing request path fails closed.
    if (legacyProfile && settings.connectionProfile !== current) settings.connectionProfile = current;
}

function ensureExtensionsMenuButton() {
    const menu = document.querySelector('#extensionsMenu');
    if (!menu) return false;
    if (document.getElementById('mma-extension-menu-button')) return true;

    const button = document.createElement('div');
    button.id = 'mma-extension-menu-button';
    button.className = 'list-group-item flex-container flexGap5 interactable';
    button.title = getThemeConfig().menuTitle || getThemeConfig().shortLabel;
    button.innerHTML = `<div class="${getExtensionMenuIconClass()}" aria-hidden="true"></div><span class="mma-menu-label">${escapeHtml(localizeMapUiText('지도'))}</span>`;
    button.addEventListener('click', () => {
        openMap();
    });
    menu.appendChild(button);
    return true;
}

function safeInitStep(label, fn) {
    try {
        fn();
    } catch (error) {
        console.error(`[MarauderMap] init step failed: ${label}`, error);
    }
}

function scheduleMapPromptSync() {
    if (promptSyncTimer !== null) clearTimeout(promptSyncTimer);
    const epoch = lifecycleEpoch;
    promptSyncTimer = setTimeout(() => {
        promptSyncTimer = null;
        if (lifecycleEnabled && lifecycleEpoch === epoch) syncExtensionPrompt({createMemory:false});
    }, 0);
}

function handleMapChatChanged() {
    if (!initialized || !lifecycleEnabled) return;
    const beforeSignature = lastKnownChatSignature;
    const beforeMetadata = lastKnownChatMetadata;
    const currentSignature = rememberCurrentChatSignature();
    if (beforeSignature === currentSignature && beforeMetadata === lastKnownChatMetadata) {
        scheduleMapPromptSync();
        return;
    }
    cancelActiveMapGeneration('chat changed');
    cancelAuxiliaryJobs('chat changed');
    hideActiveMapLoaders();
    visibleTrackedRouteKey = '';
    closeMap('chat.changed');
    try { safeContext()?.setExtensionPrompt?.(EXTENSION_PROMPT_KEY,''); } catch { /* noop */ }
    scheduleMapPromptSync();
}

function isAppUiReady() {
    return Boolean(
        document.body &&
        document.getElementById('extensionsMenu') &&
        (document.getElementById('extensions_settings') || document.getElementById('extensions_settings2'))
    );
}

function handleMapLifecycleReady() {
    if (!lifecycleEnabled || initialized) return;
    if (isContextReady() && isAppUiReady()) init();
}

function bindAppLifecycleHooks() {
    if (appLifecycleHooksBound) return;
    const context = safeContext();
    const eventSource = context?.eventSource;
    const eventTypes = context?.event_types || context?.eventTypes || {};
    if (!eventSource?.on) return;

    const seen = new Set();
    const handlers = [];
    for (const key of ['APP_INITIALIZED', 'APP_READY']) {
        const eventName = eventTypes[key];
        if (!eventName || seen.has(eventName)) continue;
        seen.add(eventName);
        const handler = () => handleMapLifecycleReady();
        eventSource.on(eventName, handler);
        handlers.push({ eventName, handler });
    }
    appLifecycleHandlers = handlers;
    appLifecycleHooksBound = handlers.length > 0;
}

function unbindAppLifecycleHooks() {
    if (!appLifecycleHooksBound && !appLifecycleHandlers.length) return;
    const context = safeContext();
    const eventSource = context?.eventSource;
    for (const { eventName, handler } of appLifecycleHandlers) {
        try {
            if (typeof eventSource?.off === 'function') eventSource.off(eventName, handler);
            else if (typeof eventSource?.removeListener === 'function') eventSource.removeListener(eventName, handler);
        } catch { /* noop */ }
    }
    appLifecycleHandlers = [];
    appLifecycleHooksBound = false;
}

function init() {
    if (!lifecycleEnabled || initialized || !isContextReady()) return;

    initialized = true;
    rememberCurrentChatSignature();
    safeInitStep('setupExtensionButtonInSettings', setupExtensionButtonInSettings);
    safeInitStep('ensureExtensionsMenuButton', ensureExtensionsMenuButton);
    // Restore an already-existing injected map prompt quietly, but do not create
    // map DOM, run migrations, or touch chat memory during SillyTavern boot.
    safeInitStep('syncExtensionPromptExistingOnly', () => syncExtensionPrompt({ createMemory: false }));
    // No notebook file access until the current RP or a user action needs it.

    safeInitStep('event hooks', () => {
        const { eventSource, event_types } = stContext();
        if (!chatChangedHooked && eventSource?.on && event_types?.CHAT_CHANGED) {
            eventSource.on(event_types.CHAT_CHANGED, handleMapChatChanged);
            chatChangedHooked = true;
        }
        if (!generationPromptHooked && eventSource?.on && event_types?.GENERATION_AFTER_COMMANDS) {
            eventSource.on(event_types.GENERATION_AFTER_COMMANDS, syncSelectionBeforeGeneration);
            generationPromptHooked = true;
        }
    });
}

function startLifecycleInit() {
    if (!lifecycleEnabled || initialized) return;
    bindAppLifecycleHooks();

    // Re-enabling after SillyTavern is already ready should initialize immediately.
    // During normal startup, APP_INITIALIZED / APP_READY perform the setup instead.
    if (document.readyState !== 'loading' && isContextReady() && isAppUiReady()) {
        handleMapLifecycleReady();
        return;
    }

    // One standard DOM readiness callback is retained only for clients where the
    // extension activate hook runs before the document is interactive.
    if (document.readyState === 'loading' && !initDomReadyHandler) {
        initDomReadyHandler = () => {
            initDomReadyHandler = null;
            bindAppLifecycleHooks();
            if (isContextReady() && isAppUiReady()) handleMapLifecycleReady();
        };
        document.addEventListener('DOMContentLoaded', initDomReadyHandler, { once: true });
    }
}

function activateMap() {
    lifecycleEnabled = true;
    const epoch = lifecycleEpoch;
    const pending = prepareMapUiLocale(getCurrentLocale());
    if (!pending) {
        startLifecycleInit();
        return;
    }
    return pending.catch(error => {
        console.warn('[Map] Could not load UI locale; using the English fallback.', error);
    }).then(() => {
        if (lifecycleEnabled && lifecycleEpoch === epoch) startLifecycleInit();
    });
}

export function onActivate() {
    return activateMap();
}

export function onEnable() {
    return activateMap();
}

export function onDisable() {
    lifecycleEnabled = false;
    lifecycleEpoch += 1;
    if (promptSyncTimer !== null) clearTimeout(promptSyncTimer);
    promptSyncTimer = null;
    debugHookController?.abort();
    debugHookController = null;
    cancelAuxiliaryJobs('extension disabled');
    hideActiveMapLoaders();
    spellCasting = false;
    visibleTrackedRouteKey = '';
    stopMarauderSerifProtection();
    stopMapUiLocaleObservers();
    initialized = false;
    activeMapConfirmation?.();
    cancelActiveMapGeneration('extension disabled');
    if (mapResizeState) endMapResize();
    pushDebugLog('extension.disable', '확장이 비활성화됩니다.');
    try {
        safeContext()?.setExtensionPrompt?.(EXTENSION_PROMPT_KEY, '');
    } catch { /* noop */ }
    try {
        const { eventSource, event_types } = stContext();
        if (chatChangedHooked && typeof eventSource?.off === 'function' && event_types?.CHAT_CHANGED) {
            eventSource.off(event_types.CHAT_CHANGED, handleMapChatChanged);
            chatChangedHooked = false;
        }
        if (generationPromptHooked && typeof eventSource?.off === 'function' && event_types?.GENERATION_AFTER_COMMANDS) {
            eventSource.off(event_types.GENERATION_AFTER_COMMANDS, syncSelectionBeforeGeneration);
            generationPromptHooked = false;
        }
    } catch { /* noop */ }
    lastKnownChatSignature = '';
    lastKnownChatMetadata = null;
    unbindAppLifecycleHooks();
    if (initDomReadyHandler) {
        try { document.removeEventListener('DOMContentLoaded', initDomReadyHandler); } catch { /* noop */ }
        initDomReadyHandler = null;
    }
    document.getElementById(EXTENSION_ROOT_ID)?.remove();
    document.getElementById('mma-extension-menu-button')?.remove();
    document.getElementById('mma-settings-block')?.remove();
    document.body?.classList.remove('mma-control-font-ready');
}

function openQuickGuide(topic = 'board') {
    const ko = /^ko/i.test(getCurrentLocale());
    const panel = buildAmbasaGuide(document, {
  "title": [
    "지도 사용 안내",
    "Map guide"
  ],
  "starts": {
    "map": "board",
    "settings": "start",
    "toolbar": "board"
  },
  "pages": [
    {
      "key": "start",
      "nav": [
        "지도 생성",
        "Start"
      ],
      "heading": [
        "현재 RP의 주변 세계를 펼치기",
        "Explore the world around the current RP"
      ],
      "lead": [
        "확장 관리에서 연결 프로필, 테마와 출력 모드를 설정한 뒤 확장 메뉴에서 지도를 여세요.",
        "Choose a connection, theme and output mode in settings, then open Map from Extensions."
      ],
      "steps": [
        {
          "icon": "plug",
          "label": [
            "연결 프로필",
            "Connection profile"
          ],
          "body": [
            "메인 API나 별도 프로필을 선택합니다. 지도 생성과 탐색은 선택한 연결을 사용합니다.",
            "Choose the main API or a separate profile. Generation and exploration use that connection."
          ]
        },
        {
          "icon": "map-location-dot",
          "label": [
            "지도 테마",
            "Theme"
          ],
          "body": [
            "현재 RP 분위기와 취향에 맞는 테마를 선택하세요. 글씨 크기도 조절할 수 있습니다.",
            "Choose a theme that fits the RP and adjust the text size if needed."
          ]
        },
        {
          "icon": "rotate",
          "label": [
            "이어서 갱신 또는 새 지도",
            "Refresh or new map"
          ],
          "body": [
            "같은 배경이 이어지면 갱신하고 장소나 세계가 크게 바뀌면 새 지도를 생성하세요. 새 지도에도 수첩은 유지됩니다.",
            "Refresh when the setting continues; generate a fresh map after a major change. The notebook is kept."
          ]
        }
      ]
    },
    {
      "key": "board",
      "nav": [
        "지도판",
        "Map board"
      ],
      "heading": [
        "장소, 인물, 퀘스트 살펴보기",
        "Inspect places, people and quests"
      ],
      "lead": [
        "지도의 표식을 누르면 상세 정보를 볼 수 있습니다. 정보를 읽는 것만으로는 RP에 반영되지 않습니다.",
        "Select map markers to inspect details. Reading a discovery alone does not inject it into RP."
      ],
      "steps": [
        {
          "icon": "location-dot",
          "label": [
            "장소",
            "Places"
          ],
          "body": [
            "현재 상황, 주변 인물과 퀘스트를 살펴봅니다. 장소 카드의 갱신은 해당 장소만 다시 확인합니다.",
            "Inspect the situation, nearby people and quests. A place card's refresh updates only that place."
          ]
        },
        {
          "icon": "user",
          "label": [
            "인물",
            "People"
          ],
          "body": [
            "발자국이나 위치 표식을 눌러 행동과 관계, 이어갈 단서를 확인합니다. 저장된 상세가 없으면 생성할 수 있습니다.",
            "Select a person marker for actions, relationships and leads. Missing details may be generated."
          ]
        },
        {
          "icon": "list",
          "label": [
            "퀘스트",
            "Quests"
          ],
          "body": [
            "지도판 아래 목록에서 각 장소의 사건과 반영 상태를 확인합니다. 장소 이름을 눌러 이동할 수 있습니다.",
            "Check events and application status in the quest list. Select a place to navigate to it."
          ]
        },
        {
          "icon": "circle-info",
          "label": [
            "지도와 RP",
            "Map and RP"
          ],
          "body": [
            "지도 정보는 사용자가 반영 방식을 선택했을 때만 이후 RP에 전달됩니다.",
            "Map information enters subsequent RP only when you choose to apply it."
          ]
        }
      ]
    },
    {
      "key": "apply",
      "nav": [
        "반영과 수첩",
        "Apply or keep"
      ],
      "heading": [
        "읽은 정보 중 필요한 것만 반영하기",
        "Apply only the information you want"
      ],
      "lead": [
        "RP 반영과 수첩 수집은 서로 다른 작업입니다. 직접 반영한 내용은 다음 답변의 확장 프롬프트로 전달됩니다.",
        "Applying to RP and saving to the notebook are different. Applied information goes to the next reply's extension prompt."
      ],
      "steps": [
        {
          "icon": "wand-magic-sparkles",
          "label": [
            "배경 반영",
            "Apply as background"
          ],
          "body": [
            "이후 RP의 배경 정보로 전달합니다.",
            "Send the information as background."
          ]
        },
        {
          "icon": "user",
          "label": [
            "캐릭터에게 반영",
            "Apply to character"
          ],
          "body": [
            "캐릭터가 먼저 알아차리도록 전달합니다.",
            "Let the character notice first."
          ]
        },
        {
          "icon": "user",
          "label": [
            "유저에게 반영",
            "Apply to user"
          ],
          "body": [
            "유저가 먼저 알아차릴 수 있도록 전달합니다.",
            "Let the user notice first."
          ]
        },
        {
          "icon": "book",
          "label": [
            "수첩에만 수집",
            "Notebook only"
          ],
          "body": [
            "보관만 하고 RP에는 넣지 않습니다. 장소와 연결 퀘스트를 함께 수집할 수도 있습니다.",
            "Keep a record without injecting it. You can also save linked quests with a place."
          ]
        },
        {
          "icon": "ban",
          "label": [
            "반영 해제",
            "Remove application"
          ],
          "body": [
            "RP 반영 설정만 풀고 지도 원본은 남깁니다.",
            "Remove RP application while retaining the original map item."
          ]
        }
      ],
      "demo": {
        "type": "choices",
        "title": [
          "반영 방식 체험",
          "Try application modes"
        ],
        "options": [
          {
            "label": [
              "배경",
              "Background"
            ],
            "body": [
              "다음 RP의 배경 정보로 전달됩니다.",
              "Sent as background in the next RP."
            ],
            "icon": "wand-magic-sparkles"
          },
          {
            "label": [
              "캐릭터",
              "Character"
            ],
            "body": [
              "캐릭터가 먼저 정보를 알아차립니다.",
              "The character notices first."
            ],
            "icon": "user"
          },
          {
            "label": [
              "유저",
              "User"
            ],
            "body": [
              "유저가 먼저 알아차릴 수 있도록 전달합니다.",
              "The user can notice first."
            ],
            "icon": "user"
          },
          {
            "label": [
              "수첩",
              "Notebook"
            ],
            "body": [
              "기록만 저장합니다. RP 주입은 없습니다.",
              "Save the record only; no RP injection."
            ],
            "icon": "book"
          }
        ]
      }
    },
    {
      "key": "explore",
      "nav": [
        "탐색과 추적",
        "Explore"
      ],
      "heading": [
        "더 찾거나 이전 지도 복구하기",
        "Discover more or restore a map"
      ],
      "lead": [
        "이미 저장한 정보를 읽는 것과 새로운 정보를 생성하는 것은 다릅니다.",
        "Reading saved information and generating new information are different."
      ],
      "steps": [
        {
          "icon": "magnifying-glass",
          "label": [
            "검색과 탐색",
            "Search and explore"
          ],
          "body": [
            "검색은 필요한 인물이나 장소를 찾는 기능입니다. 주변 탐색은 현재 지도에 없는 새로운 대상을 별도 요청으로 찾습니다.",
            "Search for a person or place. Explore surroundings makes a separate request for new discoveries."
          ]
        },
        {
          "icon": "rotate",
          "label": [
            "전체 지도 갱신",
            "Refresh all"
          ],
          "body": [
            "현재 장면을 이어 갱신하거나 새 지도를 생성합니다. 선택된 장소 갱신과 구분하세요.",
            "Continue refreshing the scene or generate a new map. This differs from refreshing a single place."
          ]
        },
        {
          "icon": "arrow-rotate-left",
          "label": [
            "직전 지도 복구",
            "Restore previous map"
          ],
          "body": [
            "지원되는 경우 직전 지도 상태를 복구합니다. 수첩 관리와 별도입니다.",
            "Restore the previous map when available. This is separate from notebook management."
          ]
        },
        {
          "icon": "location-dot",
          "label": [
            "인물 추적과 수첩",
            "Tracking and notebook"
          ],
          "body": [
            "저장한 정보와 추적 목록을 관리하고 필요할 때 지도에서 확인합니다.",
            "Manage saved discoveries and tracked people, then inspect them on the map."
          ]
        }
      ]
    }
  ]
}, ko, topic, 'map');
    return new Popup(panel, POPUP_TYPE.TEXT, '', {
        leftAlign:true, allowVerticalScrolling:true, okButton:ko?'닫기':'Close',
    }).show();
}

function buildAmbasaGuide(doc, guide, ko, topic, slug, options = {}) {
    const lang = ko ? 0 : 1, tr = pair => pair[lang], pages = guide.pages;
    const start = guide.starts?.[topic] || topic;
    let active = Math.max(0, pages.findIndex(p => p.key === start));
    const panel = doc.createElement("section");
    panel.dataset.quickGuide = slug;
    panel.className = "ambasa-guide";
    const add = (parent, tag, cls, text) => {
        const el = doc.createElement(tag);
        if (cls) el.className = cls;
        if (text != null) el.textContent = text;
        if (parent) parent.append(el);
        return el;
    };
    const btn = (parent, label, cls, action) => {
        const b = add(parent, "button", cls, label); b.type = "button"; b.addEventListener("click", action); return b;
    };
    const icons = {"wand-magic-sparkles":"\ue2ca","book-open":"\uf518","book":"\uf02d","brain":"\uf5dc","sliders":"\uf1de","circle-info":"\uf05a","magnifying-glass":"\uf002","link":"\uf0c1","circle":"\uf111","ban":"\uf05e","code-merge":"\uf387","scissors":"\uf0c4","compress":"\uf066","pen":"\uf304","floppy-disk":"\uf0c7","arrow-rotate-left":"\uf2ea","clock":"\uf017","file-lines":"\uf15c","users":"\uf0c0","user":"\uf007","user-plus":"\uf234","globe":"\uf0ac","language":"\uf1ab","calendar-days":"\uf073","comment":"\uf075","comments":"\uf086","shuffle":"\uf074","map-location-dot":"\uf5a0","location-dot":"\uf3c5","rotate":"\uf2f1","list":"\uf03a","tag":"\uf02b","thumbtack":"\uf08d","gear":"\uf013","display":"\ue163","shield-halved":"\uf3ed","bars":"\uf0c9","calculator":"\uf1ec","chart-simple":"\ue473","scale-balanced":"\uf24e","plug":"\uf1e6","code-branch":"\uf126","gift":"\uf06b","eye":"\uf06e","font":"\uf031","sort":"\uf0dc","external-link":"\uf35d","chevron-left":"\uf053","chevron-right":"\uf054"};
    const icon = (parent, name, color) => {
        if (!name) return;
        const i = add(parent, options.web ? "span" : "i", options.web ? "ag-glyph" : "fa-solid fa-" + name);
        if (options.web) i.textContent = icons[name] || "\uf05a";
        i.setAttribute("aria-hidden", "true"); if (color) i.style.color = color;
        return i;
    };
    const style = add(panel, "style");
    style.textContent = (options.web ? "@font-face{font-family:AmbasaGuideGlyphs;src:url('../assets/iriver-native/webfonts/fa-solid-900.woff2') format('woff2');font-weight:900}.ambasa-guide .ag-glyph{font-family:AmbasaGuideGlyphs;font-weight:900;font-style:normal}" : "") +
        `.ambasa-guide{width:100%;max-width:36rem;box-sizing:border-box;margin:0 auto;text-align:start;line-height:1.5;overflow-wrap:anywhere;--ag-line:color-mix(in srgb,currentColor 20%,transparent);--ag-soft:color-mix(in srgb,currentColor 6%,transparent)}
        .ambasa-guide *{box-sizing:border-box}
        .ambasa-guide :is(h3,h4,p){margin:0}
        .ambasa-guide .ag-title{font-size:1.13em;font-weight:650;text-align:start;margin:0 0 .6em}
        .ambasa-guide .ag-nav{display:flex;flex-wrap:wrap;gap:3px 5px;border-bottom:1px solid var(--ag-line);padding-bottom:7px;margin-bottom:12px}
        .ambasa-guide .ag-button{appearance:none;font:inherit;color:inherit;background:transparent;border:1px solid transparent;box-shadow:none;border-radius:5px;padding:4px 8px;min-height:30px;min-width:30px;max-width:100%;cursor:pointer;text-align:center}
        .ambasa-guide .ag-nav .ag-button,.ambasa-guide .ag-demo-choices .ag-button{font-size:.88em;line-height:1.3;white-space:normal}
        .ambasa-guide .ag-button:is(:hover,:focus-visible){background:var(--ag-soft);border-color:var(--ag-line)}
        .ambasa-guide .ag-button[aria-pressed=true]{background:var(--ag-soft);border-color:var(--ag-line);font-weight:650}
        .ambasa-guide .ag-button:disabled{opacity:.35;cursor:default}
        .ambasa-guide .ag-body{display:grid;gap:10px;min-width:0}
        .ambasa-guide .ag-body h4{font-size:1.06em;line-height:1.35;font-weight:650}
        .ambasa-guide .ag-lead{opacity:.87;font-size:.94em}
        .ambasa-guide .ag-steps{display:grid;gap:0;min-width:0}
        .ambasa-guide .ag-step{display:grid;grid-template-columns:27px minmax(0,1fr);align-items:start;gap:8px;padding:9px 0;border-top:1px solid var(--ag-line)}
        .ambasa-guide .ag-step:first-child{border-top:0}
        .ambasa-guide .ag-step-icon{display:grid;place-items:center;border-radius:5px;background:var(--ag-soft);height:27px}
        .ambasa-guide .ag-step strong{display:block;font-weight:650;font-size:.95em;margin:0 0 2px}
        .ambasa-guide .ag-step p{font-size:.92em;line-height:1.48}
        .ambasa-guide .ag-demo{border:1px solid var(--ag-line);padding:10px;border-radius:7px;display:grid;gap:8px;min-width:0}
        .ambasa-guide .ag-demo strong{font-size:.93em}
        .ambasa-guide .ag-demo-choices{display:flex;flex-wrap:wrap;gap:4px}
        .ambasa-guide .ag-demo-choices i,.ambasa-guide .ag-demo-choices .ag-glyph{margin-inline-end:5px}
        .ambasa-guide .ag-example{white-space:pre-line;background:var(--ag-soft);padding:8px;border-radius:5px;font-size:.92em;line-height:1.5;min-width:0}
        .ambasa-guide .ag-demo-note{font-size:.79em;opacity:.68}
        .ambasa-guide .ag-footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-top:12px;border-top:1px solid var(--ag-line);padding-top:9px}
        .ambasa-guide .ag-manual{display:inline-flex;align-items:center;gap:5px;color:inherit;font-size:.87em;text-decoration:underline;text-underline-offset:2px}
        .ambasa-guide .ag-controls{display:flex;align-items:center;gap:4px;margin-inline-start:auto;flex-shrink:0}
        .ambasa-guide .ag-count{font-size:.82em;font-variant-numeric:tabular-nums;min-width:3.2em;text-align:center;opacity:.8}
        .ambasa-guide .ag-budget-bar{height:12px;border-radius:4px;display:flex;overflow:hidden;background:var(--ag-soft)}
        .ambasa-guide .ag-budget-bar>span:first-child{background:#5995ed}
        .ambasa-guide .ag-budget-bar>span:last-child{flex:1;background:#36a269}
        .ambasa-guide input[type=range]{width:100%;max-width:100%;margin:0}
        .ambasa-guide .ag-budget-caption{font-variant-numeric:tabular-nums;font-size:.88em;white-space:pre-line}
        @media(max-width:360px){.ambasa-guide .ag-button{padding:4px 6px}.ambasa-guide .ag-step{grid-template-columns:24px minmax(0,1fr);gap:6px}.ambasa-guide .ag-step-icon{height:24px}}`;
    add(panel,"h3","ag-title",tr(guide.title));
    const nav = add(panel,"nav","ag-nav"); nav.setAttribute("aria-label",ko?"사용 안내 목차":"Guide contents");
    const body = add(panel,"div","ag-body");
    const footer = add(panel,"div","ag-footer");
    const manual = add(footer,"a","ag-manual");
    manual.href = "https://ambasas2.github.io/"+(ko?"ko":"en")+"/"+slug+".html";
    manual.target="_blank"; manual.rel="noopener noreferrer"; icon(manual,"external-link");
    manual.append(doc.createTextNode(ko?"사용설명서 바로가기":"Open user guide"));
    const controls = add(footer,"div","ag-controls");
    const previous = btn(controls,"","ag-button",()=>show(active-1)); icon(previous,"chevron-left"); previous.setAttribute("aria-label",ko?"이전 페이지":"Previous page");
    const count = add(controls,"span","ag-count"); count.setAttribute("role","status");
    const next = btn(controls,"","ag-button",()=>show(active+1)); icon(next,"chevron-right"); next.setAttribute("aria-label",ko?"다음 페이지":"Next page");
    const tabs = pages.map((p,i)=>{const b=btn(nav,tr(p.nav),"ag-button",()=>show(i)); b.dataset.guidePage=p.key; return b;});
    function renderDemo(parent,demo) {
        const sample=add(parent,"section","ag-demo"); add(sample,"strong","",tr(demo.title));
        if(demo.type==="choices"){
            const group=add(sample,"div","ag-demo-choices"); group.setAttribute("role","group"); group.setAttribute("aria-label",tr(demo.title));
            const example=add(sample,"div","ag-example"); example.setAttribute("aria-live","polite");
            const buttons=demo.options.map((o,i)=>{const b=btn(group,"","ag-button",()=>select(i)); b.dataset.guideDemoChoice=String(i); icon(b,o.icon,o.color); b.append(doc.createTextNode(tr(o.label))); return b;});
            function select(i){buttons.forEach((b,j)=>b.setAttribute("aria-pressed",String(i===j)));example.textContent=tr(demo.options[i].body);}
            select(0);
        } else if(demo.type==="budget"){
            add(sample,"p","ag-lead",tr(demo.lead));
            const range=add(sample,"input"); range.type="range";range.min="2000";range.max="6000";range.step="500";range.value="3000";range.setAttribute("aria-label",ko?"책별 예산 예시":"Example book cap");
            const bar=add(sample,"div","ag-budget-bar"); bar.setAttribute("aria-hidden","true"); const used=add(bar,"span"); add(bar,"span");
            const caption=add(sample,"p","ag-budget-caption"); caption.setAttribute("aria-live","polite");
            const render=()=>{const n=Number(range.value);used.style.width=(2000/n*100)+"%";caption.textContent=ko?`최대 ${n.toLocaleString("ko-KR")}토큰\n상시 2,000 / 추가 가능 ${(n-2000).toLocaleString("ko-KR")}`:`Cap ${n.toLocaleString("en-US")} tokens\nAlways on 2,000 / Remaining ${(n-2000).toLocaleString("en-US")}`;};
            range.addEventListener("input",render);render();
        }
        add(sample,"small","ag-demo-note",ko?"연습용 예시입니다. 실제 설정이나 데이터는 바뀌지 않습니다.":"Practice example. No actual settings or data are changed.");
    }
    function show(index){
        if(index<0||index>=pages.length)return;
        active=index;const p=pages[index];panel.dataset.guideActive=p.key;
        tabs.forEach((b,i)=>b.setAttribute("aria-pressed",String(i===index)));
        body.replaceChildren();add(body,"h4","",tr(p.heading));add(body,"p","ag-lead",tr(p.lead));
        const steps=add(body,"div","ag-steps");
        for(const step of p.steps){
            const item=add(steps,"div","ag-step");icon(add(item,"span","ag-step-icon"),step.icon,step.color);
            const text=add(item,"div");add(text,"strong","",tr(step.label));add(text,"p","",tr(step.body));
        }
        if(p.demo)renderDemo(body,p.demo);
        previous.disabled=index===0;next.disabled=index===pages.length-1;count.textContent=(index+1)+" / "+pages.length;
        const scroller = panel.closest(".popup-content, .lm-popup-body, dialog");
        if (scroller) scroller.scrollTop = 0;
    }
    show(active);
    return panel;
}

