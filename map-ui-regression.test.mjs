import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
function part(from, to) {
    const i = source.indexOf(from), j = source.indexOf(to, i + from.length);
    assert.ok(i >= 0 && j > i, 'missing source snippet: ' + from);
    return source.slice(i, j);
}
const playwrightModule = process.env.MAP_TEST_PLAYWRIGHT;
const browser = [process.env.MAP_TEST_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium',
    '/usr/bin/chromium-browser', '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

test('native Chromium DOM: localized changes, host font inheritance, marker identity, panel identity, resize and close', { skip: !browser && 'Set MAP_TEST_CHROME to a Chromium executable' }, async () => {
    const code = [
        part('function isKoreanMapLocale()', 'function getMapNarrativeLanguage('),
        part('function formatCompactMapTime(', 'function getSettings('),
        part('function localizeMapUiText(', 'function stContext('),
        part("let visibleTrackedRouteKey = '';", 'function renderTrackedCard('),
        part('function isMapOverlayVisible()', 'function beginMapGeneration('),
        part('function normalizePreviousMapSnapshot(', 'function createPreviousMapSnapshot('),
        part('function setupDebugHooks()', 'function setupOverlayDebugObserver('),
        part('function getViewportHeight()', 'function createRoot('),
        part('function closeMap(', 'function setBusy('),
        part('let showMapPeople', 'function renderMapView('),
        part('function renderMapView()', 'async function handleMapViewClick(').replace('function renderMapView()', 'function productionRenderMapView()'),
        part('async function handleMapViewClick(', 'function renderDiscoveryListPanel('),
        part('async function dismissDiscovery(', 'function stripEventLinesFromLocationPalette('),
        part('function stripEventLinesFromLocationPalette(', 'function renderActionPanel('),
        part('function renderActionButtons(', 'function getManageTargetInfo('),
        part('function actionToStatus(', 'function snapshotManagedItem('),
    ].join('\n');
    const harness = `
const EXTENSION_ROOT_ID = 'mma-root';
const mapLocaleObservers = new Map();
const ENGLISH_UI = { '닫기': 'Close', '검색': 'Search', '수첩': 'Notebook' };
const getMapUiDictionary = () => ENGLISH_UI;
const formatMapUiTemplate = (locale, key, value) => key === 'routeLegend' ? '👣 ' + value : value;
let locale = 'ko-kr', theme = 'modern', activeMapGeneration = null, mapResizeState = null, activeMapConfirmation = null;
let saves = 0, memory, fullViewCalls = 0, debugHookController = null, mapOpenRequest = null, directAction = null;
const getCurrentLocale = () => locale;
const getThemeKey = () => theme;
const isModernTheme = () => theme === 'modern';
const isMarauderTheme = () => theme === 'marauder';
const getThemeConfig = () => ({ key: theme, locationInfoIcon: '🎨', shortLabel: ({marauder:"Marauder’s Map",modern:'S.H.I.E.L.D. Field Locator',around:'Around'})[theme], closeText: theme==='marauder'?'Mischief Managed.':'닫기' });
const applyThemeClass=()=>{};
const hasPreviousMapSnapshot=()=>false;
const getDiscoveryUiConfig = () => ({ name: '검색' });
const getDiscoveryCategoryIcon = () => '🔎';
const mapControlIcon = (name, fallback='') => '<span class="mma-control-icon" aria-hidden="true"><i class="fa-solid fa-'+name+'"></i><span class="mma-control-fallback">'+fallback+'</span></span>';
const isRenderableMapFootstep = fp => !!fp?.label;
const isValidMapData = map => !!map?.locations?.length;
const findUnambiguousLocationNameMatch = (locations, name) => {
    const matches = locations.filter(loc => loc.name === name);
    return matches.length === 1 ? matches[0] : null;
};
const ensureMemory = () => memory;
const getExistingMemory = () => memory;
const saveMemory = () => { saves++; return Promise.resolve(true); };
const renderMapView = () => { fullViewCalls++; throw Error('Unexpected full map render'); };
const renderDiscoveryListPanel = () => { document.getElementById('mma-side-panel').innerHTML = '<div>list</div>'; };
const pushDebugLog = () => {};
const toast = () => {};
const cancelActiveMapGeneration = () => {};
const cancelAuxiliaryJobs = () => {};
const hideActiveMapLoaders = () => {};
const updateDiscoveryHistoryOutcome = () => {};
const requestDiscoveryGeneration = () => {};
const handleFootstepClick = () => {};
const renderDiscoveryPanel = () => {};
const refreshLocation = () => {};
const renderActionPanel = () => {};
const handleManageAction = (type, id, action, view) => { directAction = [type, id, action, view.dataset.mmaDirectQuests].join(':'); };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const assert = (value, message) => { if (!value) throw Error(message); };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const el = id => document.getElementById(id);
const q = selector => document.querySelector(selector);
${code}
function reset(nextTheme) {
    stopMapUiLocaleObservers();
    visibleTrackedRouteKey = '';
    theme = nextTheme;
    el(EXTENSION_ROOT_ID).innerHTML = '<div id="mma-overlay"><div id="mma-window" class="mma-theme-' + theme + '"><div id="mma-content"><div class="mma-region-name"></div><div class="mma-region-time"></div><span class="mma-last-checked"></span><nav class="mma-toolbar-actions"><button data-action="recommend">검색</button></nav><div id="mma-map-canvas" class="mma-map-canvas"></div><nav class="mma-map-filters"><button data-action="toggle-people" aria-pressed="true"><span data-count></span></button><button data-action="toggle-discoveries" aria-pressed="true"><span data-count></span></button><button data-action="all-quests" aria-pressed="false"><span data-count></span></button><button data-action="current-location"></button></nav><aside id="mma-side-panel" class="mma-side-panel"></aside></div></div></div>';
    el('mma-window').addEventListener('click', handleMapViewClick);
    showMapPeople = showMapDiscoveries = true;
    memory = {
        managedItems: [],
        selectedLocationId: 'a',
        map: { currentLocationId: 'a', locations: [
            { id:'a', name:'Same', icon:'A', situation:'first', present:['검색'] },
            { id:'b', name:'Same', icon:'B', situation:'second', present:[] },
            { id:'c', name:'Third', icon:'C', situation:'third', present:[] },
        ], events:[{ id:'e', locationId:'a', title:'quest', status:'available' }],
        footsteps:[{ id:'p', locationId:'a', label:'Person', visibleName:true, status:'old' }] },
        discoveries:[{ id:'d1', locationId:'a', title:'one', locationName:'Same', emoji:'🔎' }, { id:'d2', locationId:'c', title:'two', locationName:'Third', emoji:'🔎' }],
        trackedPeople:{ t:{ name:'Tracker', lastLocation:'Third', confidence:'high', history:[{ location:'Unique', confidence:'high' }] } },
    };
    memory.map.locations[0].name = 'Unique';
}
function fontTest() {
    document.body.style.fontFamily = 'monospace';
    for (const theme of ['marauder', 'modern', 'around']) {
        reset(theme);
        const root = el('mma-window');
        root.insertAdjacentHTML('beforeend','<div class="mma-brand">Text</div><button class="mma-spell-button">Spell</button><i id="font-icon" class="fa-solid" style="font-family:IconFont">icon</i>');
        assert(getComputedStyle(q('.mma-brand')).fontFamily === 'monospace', theme + ' text did not inherit host font');
        assert(getComputedStyle(q('.mma-spell-button')).fontFamily === 'monospace', theme + ' button did not inherit host font');
        assert(getComputedStyle(el('font-icon')).fontFamily === 'IconFont', theme + ' icon font overwritten');
    }
}

async function localeTest() {
    locale = 'en';
    const root = document.createElement('section');
    root.innerHTML = '<button id="locale-button" title="닫기">검색</button><span data-mma-no-translate>검색</span><span class="mma-node-label">수첩</span>';
    document.body.append(root);
    let rootWalks = 0, walks = 0;
    const walker = document.createTreeWalker.bind(document);
    document.createTreeWalker = (node, ...args) => { walks++; if (node === root) rootWalks++; return walker(node, ...args); };
    observeMapUiLocale(root);
    assert(el('locale-button').textContent === 'Search' && el('locale-button').title === 'Close', 'initial translation');
    assert(root.querySelector('[data-mma-no-translate]').textContent === '검색' && root.querySelector('.mma-node-label').textContent === '수첩', 'narrative/name translated');
    const initial = walks;
    el('locale-button').firstChild.data = '수첩';
    el('locale-button').title = '검색';
    await tick();
    assert(el('locale-button').textContent === 'Notebook' && el('locale-button').title === 'Search', 'local text/attribute changes not translated');
    assert(walks === initial, 'text or attribute traversed subtree');
    const child = document.createElement('div');
    child.innerHTML = '<button>닫기</button>';
    root.append(child);
    await tick();
    assert(child.textContent === 'Close' && rootWalks === 1 && walks === initial + 1, 'addition should traverse only new subtree');
    child.remove();
    await tick();
    assert(walks === initial + 1, 'removal triggered walk');
    stopMapUiLocaleObservers();
    assert(mapLocaleObservers.size === 0, 'locale observers remain');
    document.createTreeWalker = walker;
    root.remove();
    locale = 'ko-kr';
}
async function renderTest(nextTheme) {
    reset(nextTheme);
    el('mma-window').insertAdjacentHTML('beforeend','<button data-action="restore-previous-map"></button><button data-action="refresh-all"></button>');
    const restore = q('[data-action="restore-previous-map"]');
    const refresh = q('[data-action="refresh-all"]');
    refreshMapGenerationControls();
    assert(restore.disabled && !refresh.disabled, 'Restore stayed enabled without a snapshot');
    memory.previousMap = { map: memory.map };
    refreshMapGenerationControls();
    assert(!restore.disabled, 'Restore was disabled with a valid snapshot');
    activeMapGeneration = {};
    refreshMapGenerationControls();
    assert(restore.disabled && refresh.disabled, 'Generation did not disable map controls');
    activeMapGeneration = null;
    memory.previousMap = null;
    refreshMapGenerationControls();
    assert(restore.disabled && !refresh.disabled, 'Generation completion re-enabled an unavailable restore');
    renderCanvas(memory);
    selectLocation('a',memory);
    const canvas = el('mma-map-canvas'), panel = el('mma-side-panel');
    const node = q('.mma-node[data-id="a"]'), foot = q('.mma-footstep'), marker = q('.mma-discovery-marker[data-discovery-id="d1"]'), handle = el('mma-map-resize-handle');
    const savesBefore = saves;
    q('[data-action="toggle-people"]').click();
    q('[data-action="toggle-discoveries"]').click();
    assert(getComputedStyle(foot).display === 'none' && getComputedStyle(marker).display === 'none', 'visibility toggles did not hide markers');
    q('[data-action="toggle-people"]').click();
    q('[data-action="toggle-discoveries"]').click();
    assert(q('.mma-footstep') === foot && q('.mma-discovery-marker') === marker && saves === savesBefore, 'visibility toggles changed nodes or persisted memory');
    q('[data-action="all-quests"]').click();
    assert(q('.mma-quest-panel').textContent.includes('quest') && q('.mma-quest-panel [data-event-action="hold"]'), 'all quests missing content or direct actions');
    q('.mma-quest-panel [data-event-action="hold"]').click();
    assert(directAction === 'event:e:hold:all', 'quest action was not routed from the full list');
    q('[data-action="quest-location"]').click();
    assert(isViewingLocationPanel('a') && q('[data-event-action="inject"]'), 'quest location jump or direct actions missing');
    q('[data-event-action="inject"]').click();
    assert(directAction === 'event:e:inject:location', 'quest action was not routed from location details');
    memory.managedItems.push({ sourceId: 'event:e', status: 'char_notice' });
    const showsCharacterNotice = () => {
        const badge = q('.mma-event-card.char_notice .mma-event-title > span');
        return badge && getComputedStyle(badge).display !== 'none'
            && q('.mma-event-card.char_notice [data-event-action="char"][aria-pressed="true"]');
    };
    renderLocationPanel('a',memory);
    assert(showsCharacterNotice(), 'location details do not present the saved character notice consistently');
    renderAllQuests(memory);
    assert(showsCharacterNotice(), 'quest list does not present the saved character notice consistently');
    memory.managedItems.pop();
    selectLocation('a',memory);
    const currentCard = panel.firstElementChild;
    selectLocation('a',memory);
    assert(panel.firstElementChild === currentCard && saves === savesBefore, nextTheme + ' repeat selection rebuilt/saved');
    panel.innerHTML = '<div class="mma-notebook-panel">Notebook</div>';
    const notebook = panel.firstElementChild;
    showTrackedRoute('t');
    const route = q('.mma-tracked-route-layer');
    assert(route && q('.mma-tracked-route-legend') && q('[data-action="clear-route"]'), 'route did not appear');
    assert(panel.firstElementChild === notebook && q('.mma-node[data-id="a"]') === node && q('.mma-footstep') === foot && el('mma-map-resize-handle') === handle, 'route replaced unrelated DOM');
    refreshMapCanvasMarkers(memory);
    assert(q('.mma-tracked-route-layer') === route, 'unchanged route rebuilt');
    q('[data-action="clear-route"]').click();
    assert(!q('.mma-tracked-route-layer') && !q('[data-action="clear-route"]') && q('.mma-node[data-id="a"]') === node, 'clear route changed map');
    selectLocation('a',memory);
    assert(isViewingLocationPanel('a') && panel.firstElementChild !== notebook && saves === savesBefore, 'same location from notebook did not open');
    memory.map.locations[0].name = memory.map.locations[1].name;
    refreshMapCanvasMarkers(memory);
    renderLocationPanel('a',memory);
    assert(isViewingLocationPanel('a') && !isViewingLocationPanel('b'), 'duplicate names confused panel identity');
    selectLocation('b',memory);
    assert(isViewingLocationPanel('b') && saves === savesBefore + 1 && q('.mma-node[data-id="b"]').classList.contains('selected') && !node.classList.contains('selected'), 'real selection did not persist or update markers');
    const cardB = panel.firstElementChild;
    memory.map.locations[1].situation = 'new AI content';
    memory.map.footsteps[0].status = 'new';
    memory.map.events[0].status = 'ignored';
    memory.map.regionName = 'Updated region';
    memory.generatedAt = '2026-12-02T13:45:00.000Z';
    refreshVisibleMapAfterBackgroundUpdate({locationId:'b'});
    assert(panel.firstElementChild !== cardB && panel.textContent.includes('new AI content'), 'changed location did not refresh');
    assert(q('.mma-region-name').textContent === 'Updated region' && q('.mma-last-checked').textContent === '12.02 13:45', 'saved map header did not update');
    assert(q('.mma-node[data-id="a"]') === node && !node.querySelector('.mma-event-badge') && q('.mma-footstep') === foot && foot.title.endsWith('new'), 'badge/footstep change rebuilt unchanged markers');
    await dismissDiscovery('d2');
    assert(!q('.mma-discovery-marker[data-discovery-id="d2"]') && q('.mma-discovery-marker[data-discovery-id="d1"]') === marker && el('mma-map-resize-handle') === handle, 'last discovery removal rebuilt unrelated elements');
    memory.map.footsteps.push({id:'p2',locationId:'a',label:'New',visibleName:true});
    refreshMapCanvasMarkers(memory);
    assert(q('.mma-footstep[data-footstep-id="p2"]') && el('mma-map-resize-handle') === handle, 'collision layout or resize handle failed');
    q('[data-action="current-location"]').click();
    assert(isViewingLocationPanel('a') && memory.map.currentLocationId === 'a', 'return changed the actual location or missed its panel');
    assert(fullViewCalls === 0, 'whole map render called');
    await tick();
    if (nextTheme === 'modern') {
        let measurements = 0;
        canvas.getBoundingClientRect = () => { measurements++; return {height:1000, top:10}; };
        canvas.dataset.mmaUserResized = 'true';
        canvas.dataset.mmaResizeBaseHeight = '100';
        setupDebugHooks();
        window.visualViewport.dispatchEvent(new Event('resize'));
        assert(measurements === 1, 'viewport resize measured more than once');
        closeMap();
        const closedMeasurements = measurements;
        window.visualViewport.dispatchEvent(new Event('resize'));
        const hiddenCard = panel.firstElementChild;
        refreshVisibleMapAfterBackgroundUpdate({locationId:'b'});
        assert(measurements === closedMeasurements && panel.firstElementChild === hiddenCard, 'closed map measured or rendered');
    }
}
async function denseMarkerTest() {
    reset('around');
    const canvas = el('mma-map-canvas');
    canvas.style.setProperty('width', '390px', 'important');
    canvas.style.setProperty('height', '490px', 'important');
    memory.map.footsteps = Array.from({ length: 610 }, (_, i) => ({
        id: 'dense-person-' + i, locationId: 'a', label: 'Person ' + (i + 1), visibleName: true,
    }));
    memory.discoveries = Array.from({ length: 57 }, (_, i) => ({
        id: 'dense-discovery-' + i, locationId: 'a', title: 'Discovery ' + (i + 1), emoji: '🔑',
    }));
    const before = saves;
    renderCanvas(memory);
    await new Promise(requestAnimationFrame);
    const people = q('.mma-marker-group[data-marker-kind="people"]');
    const discoveries = q('.mma-marker-group[data-marker-kind="discoveries"]');
    assert(people?.textContent.includes('610') && discoveries?.textContent.includes('57'), 'dense marker counts were not preserved');
    assert(!canvas.querySelector('.mma-footstep, .mma-discovery-marker'), 'dense markers caused unbounded canvas DOM');
    const initial = people.style.cssText;
    q('[data-action="toggle-people"]').click();
    assert(getComputedStyle(people).display === 'none' && getComputedStyle(discoveries).display !== 'none', 'group visibility is not independent');
    q('[data-action="toggle-people"]').click();
    assert(people.style.cssText === initial && saves === before, 'toggle moved grouped markers or saved state');
    people.click();
    assert(document.querySelectorAll('.mma-marker-list li').length === 16, 'dense list did not paginate');
    q('.mma-marker-list [data-page="1"]').click();
    assert(q('.mma-marker-list li').textContent.includes('Person 17'), 'later grouped markers were not reachable');
}
window.productionLayoutAudit = async (nextTheme, scale, dense) => {
    reset(nextTheme);
    const root=el('mma-window');
    root.removeEventListener('click', handleMapViewClick);
    root.style.setProperty('--mma-font-scale',String(scale/13));
    root.style.setProperty('--mma-body-font-size',scale+'px');
    const labels=['계곡 입구 정류장','프랑스 전통 포도 압착 및 숙성 작업장','오래된 돌담 옆 농가 저장 공간','북서쪽 포도밭 산책로와 전망대','수확 축제 마을 빵집 앞 광장','포도 농가 외부 작업장','마을 중앙 광장','농가 지하의 오래된 와인 저장고','강을 따라 이어지는 외곽 정원'];
    memory.map.regionName='오베르뉴 제보당 계곡 포도농가';
    memory.map.timeHint='10월 23일 금요일, 정오의 포도 밟기 체험 중';
    memory.map.worldSummary='포도 즙이 튀는 활기찬 압착실과 고즈넉한 프랑스 농가가 어우러진 풍경으로 수확의 계절을 맞이한 지역 특유의 들뜬 분위기가 감돈다.';
    memory.map.locations=labels.slice(0,dense?9:6).map((name,i)=>({id:'loc-'+i,name,icon:['🐴','🍇','🗝️','🌿','🥖','🏡'][i%6],situation:'실제 상황의 상세 문장입니다. 이 문장은 정보 패널의 긴 텍스트 줄바꿈과 가로 넘침을 검사합니다.',present:['마담','카메라맨']}));
    memory.map.currentLocationId='loc-0';
    memory.selectedLocationId='loc-1';
    memory.map.footsteps=Array.from({length:dense?10:6},(_,i)=>({id:'person-'+i,locationId:'loc-'+i%memory.map.locations.length,label:['카메라맨','빵집 주인','장 피에르','길고긴여행자이름','마르셀','루이'][i%6],visibleName:true,status:'현장에 있다.'}));
    memory.discoveries=Array.from({length:dense?7:5},(_,i)=>({id:'d-'+i,locationId:'loc-'+i%memory.map.locations.length,emoji:'✉️',title:'새로운 발견 '+i,locationName:memory.map.locations[i%memory.map.locations.length].name}));
    memory.map.events=memory.map.locations.slice(0,3).map((loc,i)=>({id:'q-'+i,title:'퀘스트 '+i,locationId:loc.id,status:'available',description:'퀘스트에 대한 설명',reward:'보상'}));
    visibleTrackedRouteKey='t';
    memory.trackedPeople.t.history=[{location:labels[0],confidence:'high'},{location:labels[1],confidence:'high'}];
    memory.trackedPeople.t.lastLocation=labels[1];
    productionRenderMapView();
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const win=root.getBoundingClientRect(), canvas=el('mma-map-canvas').getBoundingClientRect();
    const issues=[];
    const visible=e=>{const css=getComputedStyle(e);return css.display!=='none'&&css.visibility!=='hidden'&&e.getBoundingClientRect().width>0;};
    const rects=[...root.querySelectorAll('.mma-node,.mma-footstep,.mma-discovery-marker,.mma-marker-group,.mma-map-home,.mma-map-discovery-trigger,#mma-map-resize-handle,.mma-map-caption,.mma-map-legend,.mma-tracked-route-legend')].filter(visible).map(e=>({name:e.className+' '+(e.dataset.id||e.dataset.footstepId||e.dataset.discoveryId||''),r:e.getBoundingClientRect()}));
    for(const {name,r} of rects){if(r.left<canvas.left-1||r.right>canvas.right+1||r.top<canvas.top-1||r.bottom>canvas.bottom+1)issues.push('board overflow '+name);}
    for(let i=0;i<rects.length;i++)for(let j=i+1;j<rects.length;j++){const a=rects[i],b=rects[j];if(Math.min(a.r.right,b.r.right)-Math.max(a.r.left,b.r.left)>1&&Math.min(a.r.bottom,b.r.bottom)-Math.max(a.r.top,b.r.top)>1)issues.push('overlap '+a.name+' / '+b.name);}
    for(const e of root.querySelectorAll('.mma-toolbar button,.mma-map-filters button')){if(!visible(e))continue;const r=e.getBoundingClientRect();if(r.left<win.left-1||r.right>win.right+1)issues.push('toolbar/filter clipped '+e.dataset.action);}
    if(root.scrollWidth>root.clientWidth+2)issues.push('horizontal modal overflow '+root.scrollWidth+'/'+root.clientWidth);
    if(root.querySelectorAll('.mma-node').length!==memory.map.locations.length)issues.push('missing locations');
    const count = [...root.querySelectorAll('.mma-node')].filter(visible).length;
    if(count!==memory.map.locations.length)issues.push('hidden locations '+count);
    return {issues, locations:count, markers:rects.length, hidden:root.querySelectorAll('.mma-marker-unplaced').length, width:Math.round(canvas.width),height:Math.round(canvas.height)};
};
(async () => {
    try {
        await fontTest();
        await localeTest();
        for (const current of ['marauder','modern','around']) await renderTest(current);
        await denseMarkerTest();
        document.body.dataset.result = 'pass';
    } catch (error) {
        document.body.dataset.result = 'fail';
        document.getElementById('result').textContent = error.stack || String(error);
    }
})();
`;
    const dir = mkdtempSync(join(tmpdir(), 'map-ui-test-'));
    try {
        const html = join(dir, 'test.html');
        const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
        const htmlSource = '<!doctype html><meta charset="utf-8"><style>' + css + '</style><body><div id="mma-root"></div><pre id="result"></pre><script>' + harness + '</script>';
        if (playwrightModule) {
            const { chromium } = createRequire(import.meta.url)(playwrightModule);
            const instance = await chromium.launch({ executablePath: browser });
            try {
                const page = await instance.newPage();
                const errors = [];
                page.on('pageerror', error => errors.push(error.message));
                await page.setContent(htmlSource);
                await page.waitForFunction(() => document.body.dataset.result, undefined, { timeout: 15000 });
                const status = await page.locator('body').getAttribute('data-result');
                assert.equal(status, 'pass', await page.locator('#result').textContent() || errors.join('\n'));
                const base = new URL('.', import.meta.url).href;
                const actualHost = process.env.MAP_TEST_HOST_THEME ? JSON.parse(readFileSync(process.env.MAP_TEST_HOST_THEME,'utf8')).custom_css : '';
                const fixture = htmlSource.replace('<style>', () => '<base href="'+base+'"><style>'+actualHost+'</style><style>').replace(harness, () => harness.slice(0,harness.lastIndexOf('(async () => {')));
                let failed=[];
                const auditFile = join(dir,'production.html');
                writeFileSync(auditFile, fixture);
                for(const width of [320,375,390,430,820,1440]) {
                    const auditPage = await instance.newPage({viewport:{width,height:width>900?900:812}});
                    auditPage.on('pageerror',e=>console.log('AUDIT PAGE ERROR',e.message));
                    await auditPage.goto(pathToFileURL(auditFile).href);
                    await auditPage.waitForFunction(() => typeof window.productionLayoutAudit === 'function',undefined,{timeout:5000});
                    for(const theme of ['marauder','modern','around']) for(const font of [10,13,24]) for(const dense of [false,true]) {
                        const result=await auditPage.evaluate(args=>window.productionLayoutAudit(...args),[theme,font,dense]);
                        if(result.issues.length)failed.push({width,theme,font,dense,...result});
                        if(process.env.MAP_TEST_SCREENSHOTS && [375,1440].includes(width) && font===13 && !dense) await auditPage.screenshot({path:join(process.env.MAP_TEST_SCREENSHOTS,theme+'-'+width+'.png')});
                    }
                    await auditPage.close();
                }
                console.log('PRODUCTION AUDIT',JSON.stringify(failed));
                assert.equal(failed.length,0,JSON.stringify(failed.slice(0,6)));
            } finally {
                await instance.close();
            }
            return;
        }
        writeFileSync(html, htmlSource);
        const args = ['--headless=new', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
            '--user-data-dir=' + join(dir, 'profile'), '--virtual-time-budget=4000', '--dump-dom', pathToFileURL(html).href];
        if (process.getuid?.() === 0) args.unshift('--no-sandbox');
        const result = spawnSync(browser, args, { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
        assert.equal(result.status, 0, result.error?.message || result.stderr?.slice(-2000));
        const failure = result.stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
        assert.ok(result.stdout.includes('data-result="pass"'), failure || 'Browser test did not finish');
    } finally {
        rmSync(dir, {recursive:true,force:true});
    }
});

test('collision checks reserve the corners of a place label as well as the pin', () => {
    const collision = new Function(
        part('function hasFootstepCollision(', 'function getFootstepPosition(') + '\nreturn hasFootstepCollision;')();
    const place = { x: 50, y: 50, r: 13, halfWidth: 14, halfHeight: 10 };
    assert.equal(collision(62, 59, [place]), true);
    assert.equal(collision(66, 61, [place]), false);
});

test('marker placement fits full rectangles and returns no position when crowded', () => {
    const place = new Function(
        part('function clampPositionValue(', 'function selectLocation(') + '\nreturn getFootstepPosition;')();
    const bounds = { left: 0, top: 0, right: 160, bottom: 120 };
    const size = { halfWidth: 20, halfHeight: 16 };
    const obstacle = { x: 55, y: 45, halfWidth: 28, halfHeight: 22 };
    const safe = { x: 108, y: 45 };
    assert.deepEqual(place({ x: 90, y: 67 }, size, [obstacle], [{ x: 90, y: 67 }, safe], bounds), safe);
    assert.equal(place({ x: 90, y: 67 }, size, [obstacle], [{ x: 90, y: 67 }], bounds), null);
});

test('markers can use an unobstructed gap between coarse grid points', () => {
    const place = new Function(
        part('function clampPositionValue(', 'function getMapMarkerCandidates(') + '\nreturn getFootstepPosition;')();
    const size = { halfWidth: 15, halfHeight: 15 };
    const anchor = { x: 50, y: 50 };
    const occupied = [{ x: 30, y: 50, halfWidth: 30, halfHeight: 50 }];
    const coarsePoints = [{ x: 60, y: 50 }, { x: 90, y: 50 }];
    const bounds = { left: 0, top: 0, right: 100, bottom: 100 };
    assert.equal(place(anchor, size, occupied, coarsePoints, bounds), null);
    const target = place(anchor, size, occupied, coarsePoints, bounds, true);
    assert.ok(target && target.x >= 75 && target.x <= 85);
    assert.equal(target.y, 50);
});

test('Bonbon theme migration saves the display choice once and leaves all map data intact', () => {
    const notebook = { trackedPeople: { a: { name: 'Else' } }, managedItems: [{ id: 'quest' }] };
    const settings = { theme: 'bonbon', characterNotebooks: notebook };
    let saves = 0;
    const create = new Function('THEME_OPTIONS', 'getSettings', 'saveSettings',
        part('function normalizeTheme(', 'function getThemeConfig(') + '\nreturn getThemeKey;');
    const getTheme = create({ marauder: {}, modern: {}, around: {} }, () => settings, () => saves++);
    assert.equal(getTheme(), 'around');
    assert.equal(settings.theme, 'around');
    assert.equal(getTheme(), 'around');
    assert.equal(saves, 1);
    assert.equal(settings.characterNotebooks, notebook);
});

test('extension settings buttons leave font size to the SillyTavern host', () => {
    const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector]) => /\.mma-debug-settings-button\b|#mma-reset-character-notebook\b|#mma-copy-debug\b|#mma-clear-debug\b|#mma-settings-block\s+button\b|\.mma-debug-actions\s+button\b/.test(selector));
    assert.ok(rules.length > 10);
    for (const [, selector, declarations] of rules) assert.doesNotMatch(declarations, /\bfont-size\s*:/, selector.trim());
});
