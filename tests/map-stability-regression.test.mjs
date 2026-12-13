import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { writeNotebookSnapshot, readNotebookSnapshot, writeNotebookIndex, readNotebookIndex, findExistingNotebookKeys, notebookPath } from '../map-notebook-storage.mjs';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const core = source.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export (?=(?:async )?function|const|let|class)/gm, '');
const clone = value => structuredClone(value);
const basicMap = () => ({locations:[{id:'a',name:'Hall',present:[]}],events:[],footsteps:[],currentLocationId:'a'});
const owner = avatar => ({avatar,name:avatar});
const chat = (characterId = 0, chatId = 'same') => ({
    characterId,chatId,name1:'User',name2:'Character',
    characters:[owner('리무스.png'),owner('캐서린.png')],
    chatMetadata:{marauders_map_state:{map:basicMap(),mapRevision:'r1',previousMap:null,discoveries:[],discoveryHistory:[],managedItems:[],trackedPeople:{},recommendations:[],searchResults:[],footstepProfiles:{}}},
    extensionSettings:{marauders_map:{theme:'marauder',connectionProfile:'main',outputMode:'basic'}},
    saveMetadata:async()=>true,
});
function harness(context = chat()) {
    const holder = {ctx:context};
    const prompt = [];
    context.setExtensionPrompt = (_key,text)=>prompt.push(text);
    const removed = [], notices = [], nodes = new Map();
    const win = new EventTarget();
    win.visualViewport = new EventTarget();
    const doc = {body:{classList:{remove(){}}},getElementById:id=>nodes.get(id) || null,removeEventListener(){}};
    const global = {SillyTavern:{getContext:()=>holder.ctx},structuredClone};
    const api = new Function('globalThis','document','window','getCurrentLocale','ENGLISH_UI','getMapUiDictionary','formatMapUiTemplate','AbortController','structuredClone',
        core + '\nreturn {'+
        'getCharacterKeyForRecord,getLegacyCharacterKeyForRecord,getCurrentCharacterKey,getStableChatSignature,knownNotebookIdentities,upsertTrackedPerson,normalizeMap,'+
        'beginAuxiliaryJob,assertAuxiliaryJob,finishAuxiliaryJob,cancelAuxiliaryJobs,beginMapGeneration,assertCurrentMapGeneration,cancelActiveMapGeneration,'+
        'generateQuietWithSelectedProfile,generateRecommendations,refreshTrackedPerson,restorePreviousMap,resetStoredCharacterNotebook,initializeNotebookStorage,ensureNotebookStorage,saveMemory,'+
        'readSavedInjectionContext,syncExtensionPrompt,syncSelectionBeforeGeneration,setupDebugHooks,onDisable,handleMapChatChanged,'+
        'memory:()=>getExistingMemory(),keys:()=>({notebookFiles,notebookFileIndex,notebookFileRevisions}),'+
        'setup:(books={},revisions={})=>{notebookFilesReady=true;notebookAllFilesReady=true;notebookStorageInit=null;notebookFiles=books;notebookFileRevisions=revisions;notebookFileIndex={keys:Object.keys(books),backup:""};},'+
        'setHooks:o=>{if(o.ensureMemory)ensureMemory=o.ensureMemory;if(o.saveMemory)saveMemory=o.saveMemory;if(o.generate)generateQuietWithSelectedProfile=o.generate;if(o.loader)withLoader=o.loader;if(o.render)renderRecommendationPanel=o.render;if(o.close)closeMap=o.close;if(o.sync)syncExtensionPrompt=o.sync;if(o.write)writeNotebookSnapshot=o.write;if(o.readIndex)readNotebookIndex=o.readIndex;if(o.readSnapshot)readNotebookSnapshot=o.readSnapshot;if(o.writeIndex)writeNotebookIndex=o.writeIndex;if(o.findKeys)findExistingNotebookKeys=o.findKeys;if(o.saveSettings)saveSillyTavernSettings=o.saveSettings;if(o.toast)toast=o.toast;if(o.renderMap)renderMapView=o.renderMap;if(o.route)refreshTrackedRoute=o.route;if(o.isVisible)isMapOverlayVisible=o.isVisible;if(o.renderNotebook)renderNotebookPanel=o.renderNotebook;if(o.buildTrack)buildTrackRefreshPrompt=o.buildTrack;},'+
        'arm:()=>{initialized=true;rememberCurrentChatSignature();},isEnabled:()=>lifecycleEnabled,debugController:()=>debugHookController,'+
        'setIdentity:()=>{const m=getExistingMemory();m.sharedNotebookKey=getCurrentCharacterKey();return m;},'+
        'disablePreload:()=>{notebookFilesReady=false;notebookAllFilesReady=false;loadedNotebookOwners.clear();notebookStorageInit=null;}};'
    )(global,doc,win,()=> 'ko',{},()=>({}),(_locale,_key,...values)=>values.join(' '),AbortController,structuredClone);
    api.setHooks({toast:(text,type)=>notices.push({text,type})});
    return {api,holder,prompt,removed,notices,nodes,win,doc,global};
}

test('exact avatar keys keep Hangul, CJK, accents, case, punctuation and groups apart',()=>{
    const {api,holder}=harness();
    const keys=['리무스.png','캐서린.png','测试.png','測試.png','A B.png','A_B.png','A-B.png','a-b.png','é.png','e.png'].map(avatar=>api.getCharacterKeyForRecord(owner(avatar)));
    assert.equal(new Set(keys).size,keys.length);
    assert.equal(api.getCharacterKeyForRecord(owner('리무스.png')),keys[0]);
    const character=api.getCurrentCharacterKey();holder.ctx.groupId='0';
    assert.notEqual(api.getCurrentCharacterKey(),character);
    holder.ctx.groupId='1';assert.notEqual(api.getCurrentCharacterKey(),character);
});

test('same filename chat on another character invalidates jobs and closes old overlay',()=>{
    const h=harness(), {api,holder}=h;
    api.arm();
    const memory=api.memory(), aux=api.beginAuxiliaryJob('place-search',memory), map=api.beginMapGeneration('refresh');
    const before=api.getStableChatSignature();
    let closed=0;api.setHooks({close:()=>closed++});
    holder.ctx=chat(1,'same');api.handleMapChatChanged();
    assert.notEqual(api.getStableChatSignature(),before);
    assert.equal(closed,1);
    assert.equal(aux.controller.signal.aborted,true);
    assert.equal(map.controller.signal.aborted,true);
    assert.throws(()=>api.assertAuxiliaryJob(aux));
    assert.throws(()=>api.assertCurrentMapGeneration(map));
});

test('same-chat metadata replacement invalidates pending auxiliary result',()=>{
    const {api,holder}=harness();
    const job=api.beginAuxiliaryJob('footstep',api.memory(),'p');
    holder.ctx.chatMetadata=clone(holder.ctx.chatMetadata);
    assert.throws(()=>api.assertAuxiliaryJob(job));
    api.finishAuxiliaryJob(job);
});

test('same tracked Korean name updates prior entry and retains history; different names never collide',()=>{
    const {api}=harness();
    const memory=api.memory();api.setHooks({ensureMemory:()=>memory});
    memory.trackedPeople['old-random']={id:'old',name:'홍길동',history:[{location:'Hall'}]};
    api.upsertTrackedPerson({id:'new',name:'홍길동',lastLocation:'Garden'});
    api.upsertTrackedPerson({id:'other',name:'김길동',lastLocation:'Library'});
    api.upsertTrackedPerson({id:'repeat',name:'김길동',lastLocation:'Gate'});
    assert.equal(Object.keys(memory.trackedPeople).length,2);
    assert.equal(memory.trackedPeople['old-random'].id,'old');
    assert.equal(memory.trackedPeople['old-random'].history.length,1);
    assert.equal(memory.trackedPeople['old-random'].lastLocation,'Garden');
    assert.equal(Object.values(memory.trackedPeople).find(x=>x.name==='김길동').lastLocation,'Gate');
});

test('focused normalization preserves known quest status while new quests remain available',()=>{
    const {api}=harness();
    const raw={locations:[{id:'a',name:'Hall'},{id:'b',name:'Garden'}],currentLocationId:'a',
        events:[{id:'old',locationId:'a',title:'Old quest',summary:'Old',status:'injected'},{id:'fresh',locationId:'b',title:'New quest',summary:'New',status:'injected'}]};
    const normalized=api.normalizeMap(raw,{preserveEventStatuses:new Map([['old','char_notice']])});
    assert.equal(normalized.events.find(x=>x.id==='old').status,'char_notice');
    assert.equal(normalized.events.find(x=>x.id==='fresh').status,'available');
    assert.equal(api.normalizeMap(raw).events[0].status,'available');
});

test('failed rollback retains the current map and retry snapshot, without success notice',async()=>{
    const h=harness(),{api}=h;
    const memory=api.memory(),old=memory.map,prior={map:basicMap(),selectedLocationId:'a',generatedAt:'old'};
    prior.map.locations[0].name='Previous';memory.previousMap=prior;
    api.setHooks({ensureMemory:()=>memory,saveMemory:async()=>false,renderMap:()=>{throw Error('unexpected render')}});
    assert.equal(await api.restorePreviousMap(),false);
    assert.equal(memory.map,old);
    assert.equal(memory.previousMap,prior);
    assert.equal(h.notices.some(x=>x.type==='success'),false);
});

test('successful rollback consumes exactly one snapshot',async()=>{
    const h=harness(),{api}=h;
    const memory=api.memory();memory.previousMap={map:basicMap(),selectedLocationId:'a',generatedAt:'old'};
    memory.previousMap.map.locations[0].name='Previous';
    let saves=0;api.setHooks({ensureMemory:()=>memory,saveMemory:async()=>{saves++;return true},renderMap:()=>{},sync:()=>{}});
    assert.equal(await api.restorePreviousMap(),true);assert.equal(memory.map.locations[0].name,'Previous');
    assert.equal(memory.previousMap,null);assert.equal(await api.restorePreviousMap(),false);assert.equal(saves,1);
});

test('reset of A finishing while B is open does not change B metadata',async()=>{
    const h=harness(),{api,holder}=h;const key=api.getCurrentCharacterKey();
    const other=chat(1,'same'),original=clone(other.chatMetadata);
    api.setup({[key]:{managedItems:[{id:'a',status:'held'}]}},{[key]:1});
    api.setHooks({write:async()=>{holder.ctx=other;return 2},saveSettings:async()=>{}});
    assert.equal(await api.resetStoredCharacterNotebook(key),true);
    assert.deepEqual(other.chatMetadata,original);
    assert.equal(api.keys().notebookFiles[key].managedItems.length,0);
});

test('disable clears injected context, settings/menu/root and existing viewport listeners',()=>{
    const h=harness(),{api,holder,prompt,nodes}=h;const key=api.getCurrentCharacterKey();
    api.setup({[key]:{managedItems:[{title:'context',type:'location',status:'injected',locationName:'Hall',englishContext:'selected'}]}},{[key]:1});
    for(const id of ['mma-root','mma-extension-menu-button','mma-settings-block'])nodes.set(id,{remove:()=>nodes.delete(id)});
    api.syncExtensionPrompt();assert.ok(prompt.at(-1).includes('selected'));
    api.setupDebugHooks();const controller=api.debugController();assert.ok(controller&&!controller.signal.aborted);
    api.setupDebugHooks();assert.equal(api.debugController(),controller);
    api.onDisable();assert.equal(api.isEnabled(),false);assert.equal(controller.signal.aborted,true);
    assert.equal(prompt.at(-1),'');assert.equal(nodes.size,0);
    api.syncExtensionPrompt();assert.equal(prompt.at(-1),'');
});

test('place search duplicate click sends one request and stale response cannot save into another chat',async()=>{
    const h=harness(),{api,holder}=h;const memory=api.memory();let calls=0,saves=0,renders=0,finish;
    api.setHooks({ensureMemory:()=>memory,generate:()=>{calls++;return new Promise(resolve=>{finish=resolve})},
        loader:async(_text,fn)=>{try{await fn()}catch{/* simulated cancelled loader */}},
        saveMemory:async()=>{saves++;return true},render:()=>renders++});
    const first=api.generateRecommendations('Restaurants');
    await api.generateRecommendations('Restaurants');assert.equal(calls,1);
    holder.ctx=chat(1,'same');
    finish('{"items":[{"title":"Cafe"}]}');await first;
    assert.equal(saves,0);assert.equal(renders,0);assert.equal(memory.recommendations.length,0);
});

test('late tracking refresh cannot resurrect a removed tracked person or touch new chat',async()=>{
    const {api,holder}=harness();const memory=api.memory();memory.trackedPeople.p={name:'Person',lastLocation:'Hall',history:[]};
    let finish,saves=0;api.setHooks({ensureMemory:()=>memory,buildTrack:()=>'',generate:()=>new Promise(resolve=>{finish=resolve}),
        loader:async(_text,fn)=>{try{await fn()}catch{}},saveMemory:async()=>{saves++;return true},renderNotebook:()=>{}});
    const first=api.refreshTrackedPerson('p');delete memory.trackedPeople.p;
    finish('{"currentLocation":"Garden"}');await first;
    assert.equal(saves,0);assert.equal(memory.trackedPeople.p,undefined);
    memory.trackedPeople.p={name:'Person',lastLocation:'Hall',history:[]};
    const second=api.refreshTrackedPerson('p');holder.ctx=chat(1,'same');
    finish('{"currentLocation":"Garden"}');await second;
    assert.equal(saves,0);assert.equal(memory.trackedPeople.p.lastLocation,'Hall');
});

test('overlapping Map main API calls cannot overlap host response-length changes',async()=>{
    const {api,holder}=harness();let calls=0,resolve;
    holder.ctx.generateQuietPrompt=()=>{calls++;return new Promise(r=>{resolve=r})};
    const controller=new AbortController();
    const first=api.generateQuietWithSelectedProfile('first',null,{signal:controller.signal});
    await assert.rejects(api.generateQuietWithSelectedProfile('second'),/이미 지도 정보를 읽는 중/);
    controller.abort();resolve('late');
    await assert.rejects(first);assert.equal(calls,1);
    const third=api.generateQuietWithSelectedProfile('third');resolve('ok');assert.equal(await third,'ok');assert.equal(calls,2);
});

class Reader {
    async readAsDataURL(blob){try{this.result='data:application/json;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64');this.onload()}catch(error){this.error=error;this.onerror()}}
}
function filesServer() {
    const files=new Map(),response=value=>({ok:true,json:async()=>clone(value)});
    const fetcher=async(url,options)=>{
        if(url==='/api/files/verify')return response(Object.fromEntries(JSON.parse(options.body).urls.map(p=>[p,files.has(p)])));
        if(url==='/api/files/upload'){const {name,data}=JSON.parse(options.body);const path='/user/files/'+name;files.set(path,JSON.parse(Buffer.from(data,'base64').toString('utf8')));return response({path})}
        if(files.has(url))return response(files.get(url));
        return {ok:false,status:404};
    };
    return {files,fetcher};
}
const ctx={getRequestHeaders:()=>({'Content-Type':'application/json'})};
const book=title=>({managedItems:[{title}]});

test('same-module simultaneous writes serialize, reject stale writer, and keep verified recovery',async()=>{
    const oldFetch=globalThis.fetch,oldReader=globalThis.FileReader,server=filesServer();globalThis.fetch=server.fetcher;globalThis.FileReader=Reader;
    try {
        await writeNotebookSnapshot('owner',book('base'),0,ctx);
        const result=await Promise.allSettled([writeNotebookSnapshot('owner',book('A'),1,ctx,{recoverable:true,expectedNotebook:book('base')}),writeNotebookSnapshot('owner',book('B'),1,ctx,{recoverable:true,expectedNotebook:book('base')})]);
        assert.equal(result.filter(x=>x.status==='fulfilled').length,1);
        const live=await readNotebookSnapshot('owner',ctx);
        assert.equal(live.revision,2);
        assert.ok([...server.files].some(([p,v])=>p.includes('map-notebook-recovery-')&&v.notebook.managedItems[0].title===live.notebook.managedItems[0].title));
        await assert.rejects(writeNotebookSnapshot('owner',book('stale'),2,ctx,{recoverable:true,expectedNotebook:book('different')}),/changed on another device/);
    } finally {globalThis.fetch=oldFetch;globalThis.FileReader=oldReader}
});

test('stale sequential index updates merge; quarantine persists and known orphan files can be rediscovered',async()=>{
    const oldFetch=globalThis.fetch,oldReader=globalThis.FileReader,server=filesServer();globalThis.fetch=server.fetcher;globalThis.FileReader=Reader;
    try {
        await writeNotebookIndex(['base'],'',ctx);
        const first=await readNotebookIndex(ctx),second=await readNotebookIndex(ctx);
        await writeNotebookIndex([...first.keys,'A'],'',ctx,{ambiguousLegacyKeys:['png']});
        await writeNotebookIndex([...second.keys,'B'],'',ctx);
        const live=await readNotebookIndex(ctx);
        assert.deepEqual(live.keys,['A','B','base']);assert.deepEqual(live.ambiguousLegacyKeys,['png']);
        await writeNotebookSnapshot('orphan',book('orphan'),0,ctx);
        assert.deepEqual(await findExistingNotebookKeys(['absent','orphan'],ctx),['orphan']);
        assert.ok(server.files.has(notebookPath('orphan')));
    }finally{globalThis.fetch=oldFetch;globalThis.FileReader=oldReader}
});

test('map accepts a unique wrapped object without mixing reasoning or inventing a missing parent',()=>{
 const parse=Function(source.match(/function unwrapWholeJsonCodeFence[\s\S]*?\nfunction parseJson[\s\S]*?\n\}/)[0]+';return parseJson')();
 const value={locations:[{name:'{Wharf} <think>keep</think>'}]};
 const json=JSON.stringify(value);
 assert.deepEqual(parse('Note {literal} answer '+json),value);
 assert.deepEqual(parse('<think>{"fake":1}</think> [answer] '+json),value);
 assert.equal(parse(json+' '+json),null);
 assert.equal(parse('{"locations":['+json),null);
 assert.equal(parse('<think>'+json),null);
});
