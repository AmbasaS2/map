import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const body = source.match(/function registerDuplicateSettingsCleanup\([\s\S]*?\n}\r?\n(?:const cleanupExtensionHost = globalThis\.SillyTavern;\r?\n)?if \(typeof cleanupExtensionHost !== "undefined"\) (registerDuplicateSettingsCleanup\(cleanupExtensionHost, [^\n]+\);)/);
assert.ok(body, 'runtime registration must remain wired');
const args = body[1].match(/cleanupExtensionHost, (.*)\);/)[1];
const [legacyKey, currentKey, upstream] = JSON.parse('[' + args + ']');
const exact = () => ({ preferences: { font: 12, mode: 'normal' }, sequence: ['a','b'] });

function setup({ live, persisted, extra = [], discoveryError = false, settingsError = false, invalidInventory = false, duringRead, missingManifest = false } = {}) {
    const store = live ?? { [legacyKey]: exact(), [currentKey]: exact() };
    const saved = persisted ?? structuredClone(store);
    const listeners = new Map();
    let saves = 0, reads = 0, discoveries = 0;
    const installed = [
        { name: 'third-party/example-sloth', type: 'local', manifest: { display_name: 'Example (Sloth)', homePage: upstream ? 'https://github.com/' + upstream.ownRepo : 'https://github.com/example/fork' } },
        ...extra,
    ];
    const host = {
        extensionNames: installed.map(x => x.name),
        getExtensionManifest: name => missingManifest ? null : installed.find(x => x.name === name)?.manifest,
        getContext: () => ({
            extensionSettings: store,
            eventTypes: { SETTINGS_LOADED: 'loaded', SETTINGS_UPDATED: 'saved' },
            eventSource: { once: (event, fn) => { assert.ok(!listeners.has(event)); listeners.set(event, fn); } },
            getRequestHeaders: () => ({}),
            saveSettingsDebounced: () => { saves++; },
        }),
    };
    const sandbox = {
        cleanupExtensionHost: host, URL, Symbol,
        fetch: async url => {
            if (url === '/api/extensions/discover') {
                discoveries++;
                if (discoveryError) throw new Error('Unavailable');
                const result = installed.map(({name,type}) => ({name,type}));
                if (invalidInventory) result.push({ name: 'third-party/unreadable', type: 'global' });
                return { ok: true, json: async () => result };
            }
            assert.equal(url, '/api/settings/get');
            reads++;
            if (duringRead) duringRead(store);
            if (settingsError) throw new Error('Unavailable');
            return { ok: true, json: async () => ({ settings: JSON.stringify({ extension_settings: saved }) }) };
        },
    };
    const register = body[0].slice(0, body[0].lastIndexOf('\n}') + 2);
    const context = createContext(sandbox);
    runInContext(register + '\n' + body[1], context);
    return {
        store, saved, host, sandbox, register,
        get saves() { return saves; }, get reads() { return reads; }, get discoveries() { return discoveries; },
        async emit(event) {
            const fn = listeners.get(event);
            listeners.delete(event);
            fn?.();
            await runInContext("globalThis[Symbol.for('AmbasaS2.duplicateSettingsCleanup.v1')]?.tail", context);
        },
        add(oldKey, newKey) { runInContext(register + '\nregisterDuplicateSettingsCleanup(cleanupExtensionHost, ' + JSON.stringify(oldKey) + ', ' + JSON.stringify(newKey) + ');', context); },
    };
}

test('verified existing duplicate is removed, including differently ordered object properties', async () => {
    const s = setup({live: {[legacyKey]: exact(), [currentKey]: {sequence:['a','b'], preferences:{mode:'normal',font:12}}, unrelated:{keep:true}}});
    await s.emit('loaded');
    assert.ok(!Object.hasOwn(s.store, legacyKey));
    assert.deepEqual(s.store[currentKey], exact());
    assert.deepEqual(s.store.unrelated, {keep:true});
    assert.equal(s.saves, 1);
    assert.equal(s.reads, 1);
    assert.equal(s.discoveries, upstream ? 1 : 0);
});
test('missing legacy and mismatched settings cause no extra requests or save', async () => {
    for (const live of [{[currentKey]:exact()}, {[legacyKey]:exact(),[currentKey]:{...exact(), extra:1}}, {[legacyKey]:exact(),[currentKey]:{...exact(),sequence:['b','a']}}]) {
        const s = setup({live}); await s.emit('loaded'); await s.emit('saved');
        assert.deepEqual(s.store,live); assert.equal(s.reads,0); assert.equal(s.discoveries,0); assert.equal(s.saves,0);
    }
});
test('fresh copy is cleaned only after persisted new and old both match', async () => {
    const s = setup({live:{[legacyKey]:exact()}, persisted:{[legacyKey]:exact(),[currentKey]:exact()}});
    await s.emit('loaded'); assert.equal(s.reads,0);
    s.store[currentKey] = exact();
    await s.emit('saved');
    assert.ok(!Object.hasOwn(s.store,legacyKey)); assert.equal(s.saves,1);
});
test('unpersisted or changed saved copies are preserved', async () => {
    for (const persisted of [{[legacyKey]:exact()}, {[legacyKey]:exact(),[currentKey]:{changed:true}}, {[legacyKey]:{changed:true},[currentKey]:{changed:true}}]) {
        const s = setup({persisted}); await s.emit('loaded');
        assert.deepEqual(s.store[legacyKey],exact()); assert.equal(s.saves,0);
    }
});
test('a change during readback preserves both keys', async () => {
    const s=setup({duringRead:store => {store[currentKey].preferences.font=14;}});
    await s.emit('loaded'); assert.ok(Object.hasOwn(s.store,legacyKey)); assert.equal(s.saves,0);
});
test('settings readback failure preserves the source', async () => {
    const s=setup({settingsError:true}); await s.emit('loaded'); assert.ok(Object.hasOwn(s.store,legacyKey)); assert.equal(s.saves,0);
});
test('multiple extension candidates share one persisted read and one save', async () => {
    const s=setup({live:{[legacyKey]:exact(),[currentKey]:exact(), oldExample:{data:7}, newExample:{data:7}}});
    s.add('oldExample','newExample');
    await s.emit('loaded');
    assert.equal(s.reads,1); assert.equal(s.saves,1);
    assert.ok(!Object.hasOwn(s.store,legacyKey)); assert.ok(!Object.hasOwn(s.store,'oldExample'));
});
test('malformed or absent current value is never deleted', async () => {
    for (const value of [null, false, 7, [], 'text']) {
        const s=setup({live:{[legacyKey]:exact(),[currentKey]:value}});
        await s.emit('loaded'); await s.emit('saved');
        assert.ok(Object.hasOwn(s.store,legacyKey)); assert.equal(s.saves,0);
    }
});
if (upstream) {
    test('upstream folder, renamed upstream manifest, and global installation all preserve shared settings', async () => {
        const variants=[
            {name:'third-party/'+upstream.aliases[0],type:'local',manifest:{display_name:'Unknown',homePage:''}},
            {name:'third-party/renamed',type:'local',manifest:{display_name:upstream.aliases.at(-1),homePage:''}},
            {name:'third-party/different',type:'global',manifest:{display_name:'Original',homePage:'https://github.com/example/'+upstream.aliases[1]}},
        ];
        for (const extra of variants) {
            const s=setup({extra:[extra]});
            s.store.disabledExtensions=[extra.name];
            await s.emit('loaded'); assert.ok(Object.hasOwn(s.store,legacyKey)); assert.equal(s.reads,0); assert.equal(s.saves,0);
        }
    });
    test('failed discovery, missing manifest, and inventory mismatch fail closed', async () => {
        for (const opts of [{discoveryError:true},{invalidInventory:true},{missingManifest:true}]) {
            const s=setup(opts); await s.emit('loaded'); assert.ok(Object.hasOwn(s.store,legacyKey)); assert.equal(s.reads,0); assert.equal(s.saves,0);
        }
    });
    test('shared key failure does not block safe cleanup of an independent key', async () => {
        const s=setup({discoveryError:true,live:{[legacyKey]:exact(),[currentKey]:exact(), oldExample:{data:7}, newExample:{data:7}}});
        s.add('oldExample','newExample'); await s.emit('loaded');
        assert.ok(Object.hasOwn(s.store,legacyKey)); assert.ok(!Object.hasOwn(s.store,'oldExample')); assert.equal(s.reads,1); assert.equal(s.saves,1);
    });
}
