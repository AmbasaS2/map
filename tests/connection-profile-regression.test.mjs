import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
function extract(start, end) {
    const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
    assert.ok(a >= 0 && b > a, start);
    return source.slice(a,b);
}
const create = new Function('stContext','getSettings','document','Option','localizeMapUiText','mapUiFormat','lifecycleEnabled',
    extract('function normalizeCmProfile(', 'async function runSlash(') +
    extract('function getSavedConnectionProfiles()', '\n\n',) +
    '\n' + extract('function populateConnectionProfileSelect()', 'function ensureExtensionsMenuButton()') +
    '\nreturn populateConnectionProfileSelect;');
test('Map refresh preserves explicit routing and updates only changed options', () => {
    let replacements = 0;
    const select = {options:[],value:'',isConnected:true,replaceChildren(...options){this.options=options;this.value=options[0]?.value??'';replacements++;}};
    const settings = {connectionProfile:'old name'};
    const manager = {profiles:[{id:'a',name:'old name'},{id:'unsupported',name:'hidden'}]};
    const context = {extensionSettings:{connectionManager:manager},ConnectionManagerRequestService:{getSupportedProfiles:()=>manager.profiles.filter(p=>p.id!=='unsupported')}};
    const refresh = create(()=>context,()=>settings,{getElementById:()=>select},function Option(text,value){this.text=text;this.value=value;this.dataset={};},x=>x,(k,v)=>k+': '+v,true);
    refresh();
    assert.equal(settings.connectionProfile,'a');
    assert.equal(select.value,'a');
    assert.deepEqual(select.options.map(o=>o.value),['main','a']);
    refresh();
    assert.equal(replacements,1);
    manager.profiles=[{id:'a',name:'Renamed'},{id:'b',name:'<new>'}];
    refresh();
    assert.equal(select.value,'a');
    assert.deepEqual(select.options.map(o=>o.text),['메인 API','Renamed','<new>']);
    manager.profiles=[];
    refresh();
    assert.deepEqual(select.options.map(o=>o.value),['main','a']);
    assert.equal(settings.connectionProfile,'a');
    assert.equal(select.value,'a');
    assert.match(select.options[1].text,/profileNotFound/);
    context.ConnectionManagerRequestService.getSupportedProfiles=()=>{throw Error('unavailable');};
    refresh();
    assert.equal(replacements,3);
    assert.equal(settings.connectionProfile,'a');
    settings.connectionProfile='main';
    refresh();
    assert.equal(select.value,'main');
    assert.deepEqual(select.options.map(o=>o.value),['main']);
});
test('profile refresh is limited to local settings controls and does not save or request', () => {
    assert.ok(source.includes("addEventListener('pointerdown', populateConnectionProfileSelect)"));
    assert.ok(source.includes("addEventListener('focus', populateConnectionProfileSelect)"));
    assert.ok(source.includes("addEventListener('click', populateConnectionProfileSelect)"));
    assert.doesNotMatch(extract('function populateConnectionProfileSelect()', 'function ensureExtensionsMenuButton()'),/MutationObserver|setInterval|setTimeout|saveSettings|sendRequest|renderMap/);
    assert.ok(source.includes("throw new Error(`선택한 확장 전용 프로필을 찾을 수 없습니다: ${target}`)"));
});
