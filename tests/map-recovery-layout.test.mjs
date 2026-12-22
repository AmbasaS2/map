import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import { pathToFileURL } from 'node:url';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
function part(from, to) {
    const i = source.indexOf(from), j = source.indexOf(to, i + from.length);
    assert.ok(i >= 0 && j > i, 'missing source snippet: ' + from);
    return source.slice(i, j);
}
const browser = [process.env.MAP_TEST_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium',
    '/usr/bin/chromium-browser', '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

test('full map view: typography, all markers, toolbar, selection and quest actions', { skip: !browser || !process.env.MAP_TEST_PLAYWRIGHT ? 'Set MAP_TEST_PLAYWRIGHT and Chromium' : false }, async () => {
    const code = [
        part('function isKoreanMapLocale()', 'function getMapNarrativeLanguage('),
        part('function localizeMapUiText(', 'function stContext('),
        part('const MARAUDER_SERIF_FONT', 'function applyThemeClass('),
        part("let visibleTrackedRouteKey = '';", 'function renderTrackedCard('),
        part('function isMapOverlayVisible()', 'function beginMapGeneration('),
        part('function normalizePreviousMapSnapshot(', 'function createPreviousMapSnapshot('),
        part('function setupDebugHooks()', 'function setupOverlayDebugObserver('),
        part('function getViewportHeight()', 'function createRoot('),
        part('function closeMap(', 'function setBusy('),
        part('function formatCompactMapTime(', 'function getSettings('),
        part('function renderMapView()', 'let showMapPeople = true;').replace('function renderMapView()', 'function productionRenderMapView()'),
        part('let showMapPeople = true;', 'function renderDiscoveryListPanel('),
        part('function renderActionButtons(', 'function getManageTargetInfo('),
        part('function actionToStatus(', 'function snapshotManagedItem('),
        part('async function dismissDiscovery(', 'function stripEventLinesFromLocationPalette('),
        part('function stripEventLinesFromLocationPalette(', 'function renderActionPanel('),
    ].join('\n');
    const harness = `
const EXTENSION_ROOT_ID = 'mma-root';
const mapLocaleObservers = new Map();
const ENGLISH_UI = { '닫기': 'Close', '검색': 'Search', '수첩': 'Notebook' };
const getMapUiDictionary = () => ENGLISH_UI;
const formatMapUiTemplate = (locale, key, value) => key === 'routeLegend' ? '👣 ' + value : value;
let locale = 'ko-kr', theme = 'modern', activeMapGeneration = null, mapResizeState = null, activeMapConfirmation = null;
let saves = 0, memory, fullViewCalls = 0, debugHookController = null;
const getCurrentLocale = () => locale;
const getThemeKey = () => theme;
const isModernTheme = () => theme === 'modern';
const isBonbonTheme = () => theme === 'bonbon';
const isMarauderTheme = () => theme === 'marauder';
const getThemeConfig = () => ({ key: theme, shortLabel: ({marauder:"Marauder's Map",modern:'S.H.I.E.L.D. Field Locator',around:'Around'})[theme], closeText:theme==='marauder'?'Mischief Managed.':'닫기', locationInfoIcon:'🎨' });
const applyThemeClass = () => startMarauderSerifProtection();
const hasPreviousMapSnapshot=()=>false;
const generateMap=()=>{};
const restorePreviousMap=()=>{};
const renderFailurePanel=()=>{throw Error('unexpected failure');};
const renderRecommendationPanel=()=>{};
const renderNotebookPanel=()=>{};
const renderMemoryPanel=()=>{};
const askMapConfirmation=async()=>true;
let directAction;
const handleManageAction=(type,id,action,view)=>{directAction=[type,id,action,view.dataset.mmaDirectQuests].join(':');};
const getDiscoveryUiConfig = () => ({ name: '검색' });
const getDiscoveryCategoryIcon = () => '🔎';
const mapControlIcon = (name,fallback='') => '<span class="mma-control-icon" aria-hidden="true"><i class="fa-solid fa-'+name+'"></i><span class="mma-control-fallback">'+fallback+'</span></span>';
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
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const assert = (value, message) => { if (!value) throw Error(message); };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const el = id => document.getElementById(id);
const q = selector => document.querySelector(selector);
${code}
function reset(nextTheme) {
    stopMarauderSerifProtection();
    stopMapUiLocaleObservers();
    visibleTrackedRouteKey = '';
    theme = nextTheme;
    el(EXTENSION_ROOT_ID).innerHTML = '<div id="mma-overlay"><div id="mma-window" class="mma-theme-' + theme + '"><div id="mma-content"></div></div></div>';
    showMapPeople=showMapDiscoveries=true;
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
window.productionLayoutAudit = async (nextTheme, scale, dense) => {
    reset(nextTheme);
    const root=el('mma-window');
    root.style.setProperty('--mma-font-scale',String(scale/13));
    root.style.setProperty('--mma-body-font-size',scale+'px');
    const labels=dense?['계곡 입구 정류장','프랑스 전통 포도 압착 및 숙성 작업장','오래된 돌담 옆 농가 저장 공간','북서쪽 포도밭 산책로와 전망대','수확 축제 마을 빵집 앞 광장','포도 농가 외부 작업장','마을 중앙 광장','농가 지하의 오래된 와인 저장고','강을 따라 이어지는 외곽 정원']:['계곡 입구 정류장','포도 압착실','농가 저장고 입구','포도밭 산책로','마을 빵집 앞 광장','농가 외부 안뜰'];
    memory.map.regionName='오베르뉴 제보당 계곡 포도농가';
    memory.map.timeHint='10월 23일 금요일, 정오의 포도 밟기 체험 중';
    memory.map.worldSummary='포도 즙이 튀는 활기찬 압착실과 고즈넉한 프랑스 농가가 어우러진 풍경으로 수확의 계절을 맞이한 지역 특유의 들뜬 분위기가 감돈다.';
    memory.map.locations=labels.slice(0,dense?9:6).map((name,i)=>({id:'loc-'+i,name,icon:['🐴','🍇','🗝️','🌿','🥖','🏡'][i%6],situation:'실제 상황의 상세 문장입니다. 이 문장은 정보 패널의 긴 텍스트 줄바꿈과 가로 넘침을 검사합니다.',present:['마담','카메라맨']}));
    memory.map.currentLocationId='loc-0';
    memory.selectedLocationId='loc-1';
    memory.map.footsteps=Array.from({length:dense?10:6},(_,i)=>({id:'person-'+i,locationId:'loc-'+i%memory.map.locations.length,label:['카메라맨','빵집 주인','장 피에르','길고긴여행자이름','마르셀','루이'][i%6],visibleName:true,status:'현장에 있다.'}));
    memory.discoveries=Array.from({length:dense?7:5},(_,i)=>({id:'d-'+i,locationId:'loc-'+i%memory.map.locations.length,emoji:'✉️',title:'새로운 발견 '+i,locationName:memory.map.locations[i%memory.map.locations.length].name}));
    memory.map.events=memory.map.locations.slice(0,3).map((loc,i)=>({id:'q-'+i,title:'퀘스트 '+i,locationId:loc.id,status:'available',description:'퀘스트에 대한 설명',reward:'보상'}));
    visibleTrackedRouteKey='';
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
    const toolbar=q('.mma-toolbar-actions');
    const toolbarRect=toolbar.getBoundingClientRect();
    const summaryRect=q('.mma-world-summary').getBoundingClientRect();
    const regionRect=q('.mma-region').getBoundingClientRect();
    if(summaryRect.top<regionRect.bottom-1)issues.push('summary above region');
    if(toolbarRect.top<summaryRect.bottom-1)issues.push('toolbar above or overlapping summary');
    if(toolbarRect.bottom>canvas.top+1)issues.push('toolbar overlaps board');
    // Measure the visible edge on desktop and mobile; flex-end has multiple CSSOM spellings.
    const toolbarButtons=[...toolbar.querySelectorAll('button')].filter(visible);
    if(!toolbarButtons.length)issues.push('missing toolbar controls');
    else if(Math.abs(toolbarButtons.at(-1).getBoundingClientRect().right-toolbarRect.right)>2)issues.push('toolbar right edge misaligned');
    if(innerWidth<=700 && toolbarButtons.length) {
        // Also check the optional route-control slot without changing map state.
        const extra=toolbarButtons[0].cloneNode(true);extra.dataset.action='test-route-slot';
        toolbar.insertBefore(extra,toolbarButtons[3]);
        if(extra.getBoundingClientRect().left<win.left-1 || extra.getBoundingClientRect().right>win.right+1)issues.push('toolbar optional control clipped');
        if(Math.abs(toolbarButtons.at(-1).getBoundingClientRect().right-toolbar.getBoundingClientRect().right)>2)issues.push('toolbar with route slot misaligned');
        extra.remove();
    }
    for(const e of root.querySelectorAll('.mma-toolbar button,.mma-map-filters button')){if(!visible(e))continue;const r=e.getBoundingClientRect();if(r.left<win.left-1||r.right>win.right+1)issues.push('toolbar/filter clipped '+e.dataset.action);}
    if(root.scrollWidth>root.clientWidth+2)issues.push('horizontal modal overflow '+root.scrollWidth+'/'+root.clientWidth);
    if(root.querySelectorAll('.mma-node').length!==memory.map.locations.length)issues.push('missing locations');
    const count = [...root.querySelectorAll('.mma-node')].filter(visible).length;
    if(count!==memory.map.locations.length)issues.push('hidden locations '+count);
    const people=[...root.querySelectorAll('.mma-footstep')].filter(visible).length, discoveries=[...root.querySelectorAll('.mma-discovery-marker')].filter(visible).length;
    if(!dense&&scale===13&&(people!==6||discoveries!==5))issues.push('ordinary markers hidden '+people+'/'+discoveries);
    if(nextTheme==='marauder'&&!getComputedStyle(q('.mma-brand')).fontFamily.includes('Georgia'))issues.push('Marauder lost serif');
    const initialSaves=saves;
    q('[data-action="toggle-people"]').click();
    if([...root.querySelectorAll('.mma-footstep')].some(visible))issues.push('person toggle');
    q('[data-action="toggle-people"]').click();
    q('[data-action="toggle-discoveries"]').click();
    if([...root.querySelectorAll('.mma-discovery-marker')].some(visible))issues.push('discovery toggle');
    q('[data-action="toggle-discoveries"]').click();
    if(saves!==initialSaves)issues.push('visibility saved data');
    q('[data-action="all-quests"]').click();
    if(!q('.mma-quest-panel'))issues.push('all quests missing');
    q('.mma-quest-panel [data-event-action="hold"]')?.click();
    if(directAction!=='event:q-0:hold:all')issues.push('direct quest action');
    q('[data-action="current-location"]').click();
    if(memory.selectedLocationId!==memory.map.currentLocationId||!isViewingLocationPanel(memory.map.currentLocationId))issues.push('return current location');
    el('mma-content').scrollTop=0;
    root.scrollTop=0;
    return {issues, locations:count,people,discoveries,hidden:root.querySelectorAll('.mma-marker-unplaced').length,width:Math.round(canvas.width),height:Math.round(canvas.height)};
};
 

`;
    const dir = mkdtempSync(join(tmpdir(), 'map-ui-test-'));
    try {
        const html = join(dir, 'test.html');
        const base = new URL('.', import.meta.url).href;
        const host = process.env.MAP_TEST_HOST_THEME ? JSON.parse(readFileSync(process.env.MAP_TEST_HOST_THEME,'utf8')).custom_css : '';
        const css = readFileSync(new URL('../style.css', import.meta.url),'utf8');
        const fa = process.env.MAP_TEST_FA_CSS ? '<link rel="stylesheet" href="'+pathToFileURL(process.env.MAP_TEST_FA_CSS).href+'">' : '';
        writeFileSync(html,'<!doctype html><meta charset="utf-8"><base href="'+base+'">'+fa+'<style>body{margin:0;font:13px system-ui,sans-serif;color:#333;background:#f5f0ed}*{box-sizing:border-box}button{font:inherit;color:inherit}[hidden]{display:none!important}</style><style>'+host+'</style><style>'+css+'</style><body class="mma-control-font-ready"><div id="mma-root"></div><script>'+harness+'</script>');
        const {chromium}=require(process.env.MAP_TEST_PLAYWRIGHT);
        const instance=await chromium.launch({executablePath:browser,args:['--no-sandbox','--disable-dev-shm-usage']});
        const failed=[];
        let cases=0;
        try {
            // Board artwork may fill rectangular canvases, but its illustrations
            // must retain a uniform coordinate scale at wide/tall aspect ratios.
            const artPage=await instance.newPage({viewport:{width:800,height:1000}});
            try {
                const arts=Object.fromEntries(['marauder','shield','around'].map(theme=>[theme,readFileSync(new URL('../assets/map/'+theme+'.svg',import.meta.url),'utf8')]));
                await artPage.setContent('<!doctype html><div id="art"></div>');
                const artFailures=await artPage.evaluate(arts=>{
                    const failures=[];
                    const host=document.getElementById('art');
                    for(const [width,height] of [[320,320],[720,340],[340,720],[1200,300]]) {
                        for(const [theme,art] of Object.entries(arts)) {
                            host.style.cssText='width:'+width+'px;height:'+height+'px';
                            host.innerHTML=art;
                            const svg=host.firstElementChild;
                            svg.style.width='100%';svg.style.height='100%';
                            const targets=theme==='around'?[svg.querySelector('rect')]:[...svg.querySelectorAll('[data-art]')].map(slot=>slot.firstElementChild);
                            if(!targets.length)failures.push(theme+' missing responsive art');
                            for(const target of targets) {
                                const matrix=target?.getScreenCTM();
                                if(!matrix||Math.abs(Math.hypot(matrix.a,matrix.b)-Math.hypot(matrix.c,matrix.d))>0.001)failures.push(theme+' distorted at '+width+'x'+height);
                            }
                        }
                    }
                    return failures;
                },arts);
                assert.deepEqual(artFailures,[]);
                console.log('ART 12 theme/aspect combinations; failures []');
                // Inspect the actual CSS-background path as well as the inline geometry.
                await artPage.goto(pathToFileURL(html).href);
                await artPage.evaluate(arts=>{
                    document.body.innerHTML='';
                    for(const theme of Object.keys(arts)) {
                        const board=document.createElement('div');
                        board.style.cssText='width:720px;height:340px;margin:6px;background: '+(theme==='shield'?'#0c202b':theme==='marauder'?'#f3e1bd':'#eaf0ef')+' url("assets/map/'+theme+'.svg") center/100% 100% no-repeat;';
                        document.body.append(board);
                    }
                },arts);
                if(process.env.MAP_TEST_ART_SCREENSHOT)await artPage.screenshot({path:process.env.MAP_TEST_ART_SCREENSHOT,fullPage:true,type:'jpeg',quality:65});
            } finally {await artPage.close();}
            for(const width of [320,375,390,430,820,1440]) {
                const page=await instance.newPage({viewport:{width,height:width>900?900:812}});
                page.on('pageerror',e=>console.log('PAGE ERROR',e.message));
                await page.goto(pathToFileURL(html).href);
                for(const theme of ['marauder','modern','around']) for(const scale of [10,13,24]) for(const dense of [false,true]) {
                    const result=await page.evaluate(args=>window.productionLayoutAudit(...args),[theme,scale,dense]);
                    cases++;
                    if(result.issues.length)failed.push({width,theme,scale,dense,...result});
                    if(process.env.MAP_TEST_SCREENSHOTS&&[375,1440].includes(width)&&scale===13&&!dense) {
                        await page.screenshot({path:join(process.env.MAP_TEST_SCREENSHOTS,theme+'-'+width+'.jpg'),type:'jpeg',quality:78});
                    }
                }
                await page.close();
            }
        } finally {await instance.close();}
        console.log('LAYOUT',cases,'cases; failures',JSON.stringify(failed));
        assert.equal(failed.length,0,JSON.stringify(failed.slice(0,5)));
    } finally {
        rmSync(dir, {recursive:true,force:true});
    }
});

