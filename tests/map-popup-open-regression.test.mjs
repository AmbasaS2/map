import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../index.js',import.meta.url),'utf8');
const part=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)+1));
test('map shell closes during storage check and stale opens cannot draw',async()=>{
    const code=part('async function openMap()', 'function closeMap(');
    const run=new Function(`
        let lifecycleEnabled=true,lifecycleEpoch=1,finish;
        const metadata={},classes=new Set(['mma-hidden']),events=[];
        const overlay={isConnected:true,classList:{add:x=>classes.add(x),remove:x=>classes.delete(x),contains:x=>classes.has(x)},setAttribute(){}};
        const content={inert:false},root={};
        const document={body:{classList:{contains:()=>true}},getElementById:id=>id==='mma-overlay'?overlay:id==='mma-content'?content:root};
        const EXTENSION_ROOT_ID='root',getStableChatSignature=()=> 'a',safeContext=()=>({chatMetadata:metadata}),isContextReady=()=>true;
        const setupDebugHooks=()=>{},pushDebugLog=()=>{},getSettings=()=>{},createRoot=()=>{},observeMapUiLocale=()=>{},applyFontScale=()=>{},applyThemeClass=()=>{},startMarauderSerifProtection=()=>{};
        const setBusy=(v)=>events.push(v?'busy':'idle'),ensureNotebookStorage=()=>new Promise(r=>{events.push('read');finish=r;}),getCurrentCharacterKey=()=> 'A';
        const ensureMemory=()=>({map:{}}),getThemeKey=()=> 'theme',isValidMapData=()=>true,renderMapView=()=>events.push('render'),renderSpellScreen=()=>events.push('spell'),renderFailurePanel=()=>events.push('error');
        ${code}
        return {openMap,overlay,classes,content,events,finish:()=>finish()};
    `)();
    const pending=run.openMap();
    assert.equal(run.classes.has('mma-hidden'),false);assert.equal(run.content.inert,true);
    assert.deepEqual(run.events,['busy','read']);
    delete run.overlay._mmaOpenRequest;run.classes.add('mma-hidden');run.finish();
    await pending;assert.deepEqual(run.events,['busy','read']);
});
test('closed notebook sections contain headers only; render and bind on first disclosure',()=>{
    const fn=part('function renderNotebookPanel()', 'let visibleTrackedRouteKey');
    const markup=fn.slice(fn.indexOf('panel.innerHTML'),fn.indexOf('panel.querySelector'));
    for(const name of ['tracked','history','recommendations'])assert.match(markup,new RegExp('data-mma-notebook-section="'+name+'"'));
    assert.doesNotMatch(markup,/renderTrackedCard\(|renderSearchHistoryCard\(|renderRecommendationCards\(/);
    assert.match(fn,/if \(!section.open \|\| !section.isConnected/);
    assert.match(fn,/section.removeEventListener\('toggle', reveal\)/);
    assert.match(fn,/surface.render\(\)/);
});

test('managed cards reuse the selected notebook state and preserve action markup',()=>{
    const extract=name=>{const i=source.indexOf('function '+name+'(');assert.ok(i>=0,name);return source.slice(i,source.indexOf('\n}',i)+2);};
    const fn=['getManagedPanelItems','renderManagedItemCard','renderActionButtons','getEventDisplayTitle','getEventDisplayLocationName','statusLabel'].map(extract).join('\n');
    const f=new Function(`
        let reads=0;
        const memory={managedItems:Array.from({length:300},(_,i)=>({id:'m'+i,status:['held','injected','char_notice','user_notice'][i%4],title:'Item '+i,locationName:'Location '+i,summary:'Synthetic'}))};
        memory.managedItems.push({id:'ignored',status:'ignored'});
        const ensureMemory=()=>{reads++;return memory;};
        const escapeHtml=x=>String(x),isGenericEventTitle=()=>false,stripLong=x=>x,mapControlIcon=x=>x,localizeMapUiText=x=>x,actionToStatus=a=>({inject:'injected',char:'char_notice',user:'user_notice',hold:'held'})[a],renderQuestReward=()=>'';
        ${fn}
        return {memory,ensureMemory,getManagedPanelItems,renderManagedItemCard,renderActionButtons,reads:()=>reads};
    `)();
    const active=f.getManagedPanelItems(f.ensureMemory());
    assert.equal(active.length,300);
    const markup=active.map(f.renderManagedItemCard);
    assert.equal(f.reads(),1);
    for(const [i,item] of active.entries()){
        assert.ok(markup[i].includes(f.renderActionButtons('managed',item.id)));
        assert.equal((markup[i].match(/aria-pressed="true"/g)||[]).length,1);
    }
    assert.equal(f.reads(),301);
    assert.match(source,/const managed = getManagedPanelItems\(memory\)/);
    assert.match(source,/const active = getManagedPanelItems\(memory\)/);
});
