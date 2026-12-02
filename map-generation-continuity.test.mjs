import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
const names = [
    'exactPresentTextKey', 'isValidMapData', 'uniqueStrings', 'stripLong',
    'preserveContinuedMapIdentities', 'sameContinuedMapArea', 'buildMapContinuationMemory',
    'mergeLocationEvents', 'mergeLocationFootsteps', 'reviewLocationIconsWithAi',
];
function extractFunction(name) {
    const match = new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm').exec(source);
    assert.ok(match, name);
    return match[0];
}
const functions = names.map(extractFunction).join('\n');
const api = new Function(`const FOOTSTEP_LIMIT = 16; ${functions}\nreturn { ${names.join(', ')} };`)();

test('same-area refresh preserves distinct Japanese place, person and quest identities', () => {
    const map = {
        regionName: '霧の港',
        locations: [{ id: 'old-office', name: '港務所' }, { id: 'old-warehouse', name: '倉庫' }],
        currentLocationId: 'old-office',
        footsteps: [{ id: 'old-person', label: '凛', locationId: 'old-warehouse' }],
        events: [
            { id: 'old-first', title: '壊れた錨', locationId: 'old-warehouse', status: 'applied' },
            { id: 'old-second', title: '潮の記録', locationId: 'old-warehouse', status: 'ignored' },
        ],
    };
    const refreshed = {
        regionName: '霧の港',
        locations: [{ id: 'next-warehouse', name: '倉庫' }, { id: 'next-office', name: '港務所' }],
        currentLocationId: 'next-office',
        footsteps: [{ id: 'next-person', label: '凛', locationId: 'next-office' }],
        events: [
            { id: 'next-first', title: '壊れた錨', locationId: 'next-warehouse' },
            { id: 'next-second', title: '潮の記録', locationId: 'next-warehouse' },
        ],
    };
    api.preserveContinuedMapIdentities(map, refreshed);
    assert.equal(refreshed.currentLocationId, 'old-office');
    assert.deepEqual(refreshed.footsteps, [{ id: 'old-person', label: '凛', locationId: 'old-office' }]);
    assert.deepEqual(refreshed.events.map(({ id, status }) => [id, status]), [['old-first', 'applied'], ['old-second', 'ignored']]);
    assert.deepEqual(refreshed.locations.map(({ id, eventIds }) => [id, eventIds]), [
        ['old-warehouse', ['old-first', 'old-second']], ['old-office', []],
    ]);
    assert.equal(api.sameContinuedMapArea(map, { regionName: '夜の駅' }), false);
});

test('focused refresh retains a matching quest id and does not revive a dismissed quest', () => {
    const active = { id: 'quest', title: '潮の記録', locationId: 'office', status: 'available' };
    const ignored = { id: 'dismissed', title: '壊れた錨', locationId: 'office', status: 'ignored' };
    const other = { id: 'other', title: '潮の記録', locationId: 'warehouse', status: 'available' };
    assert.deepEqual(api.mergeLocationEvents([active, ignored, other], [{ title: active.title, summary: 'Changed since last observation.' }], 'office'), [
        ignored, other, { ...active, summary: 'Changed since last observation.' },
    ]);
    assert.deepEqual(api.mergeLocationEvents([ignored, other], [{ title: ignored.title }], 'office'), [ignored, other]);
    assert.deepEqual(api.mergeLocationEvents([active, ignored, other], [{ title: active.title }], 'office', [{ sourceId: 'event:quest', status: 'applied' }]), [active, ignored, other]);
});

test('focused refresh preserves matching named signal ids and limits returned movement to the target place', () => {
    const other = { id: 'other', label: '鈴', locationId: 'warehouse' };
    const prior = { id: 'rin-signal', label: '凛', locationId: 'office' };
    const updated = [{ label: '凛', locationId: 'warehouse', status: 'Reading the ledger.' }];
    assert.deepEqual(api.mergeLocationFootsteps([other, prior], updated, 'office'), [
        other, { ...prior, status: 'Reading the ledger.' },
    ]);
});

test('an explicit empty review target exits before any AI request', async () => {
    assert.equal(await api.reviewLocationIconsWithAi({ locations: [{ id: 'a', icon: '🏮' }] }, { targetLocationIds: [] }), false);
});

test('a collected discovery is an exclusion rather than a fresh location observation during refresh', () => {
    const map = { locations: [{ id: 'steps', name: 'Lamp Steps' }], currentLocationId: 'steps' };
    const observation = 'A waxed tinder slip is tucked under the third lamp.';
    const memory = {
        discoveries: [{ title: 'Waxed Tinder', locationName: 'Lamp Steps', observation }],
        discoveryHistory: [{ titleKey: 'waxed tinder', locationName: 'Lamp Steps', outcome: 'held', observation }],
    };
    const prompt = api.buildMapContinuationMemory(map, memory);
    const [mapReference, exclusionContext] = prompt.split('[Already shown discoveries: exclusion list]');
    assert.ok(exclusionContext);
    assert.doesNotMatch(mapReference, /waxed tinder/i);
    assert.ok(!prompt.includes(observation));
    assert.match(exclusionContext, /"name":"waxed tinder","location":"Lamp Steps","outcome":"held"/);
    assert.match(exclusionContext, /current location clue, scene detail, or quest/);
    assert.match(exclusionContext, /roleplay independently establishes its present state/);
    assert.match(api.buildMapContinuationMemory(map, { discoveries: memory.discoveries }), /"outcome":"shown"/);
});

test('discovery instructions prioritize the newest roleplay location over the older footstep', () => {
    const memory = { map: {
        locations: [{ id: 'catwalk', name: 'West Catwalk' }, { id: 'shed', name: 'Rope Shed' }],
        footsteps: [{ locationId: 'catwalk', label: 'Della Finn', status: 'Reads the floats.' }],
    } };
    const roleplay = 'Della Finn left the West Catwalk and is now with Ada Kerr in the Rope Shed.';
    const buildPrompt = new Function('memory', 'roleplay', `
        const OUTPUT_MODE_CONFIGS = { basic: { discoveryRange: '5~7' } };
        const DISCOVERY_HISTORY_LIMIT = 30;
        const ensureMemory = () => memory;
        const normalizeOutputMode = mode => mode;
        const isRenderableMapFootstep = () => true;
        const getMapNarrativeLanguage = () => 'English';
        const getCurrentUserName = () => 'Neri Ash';
        const getCurrentCharacterName = () => 'Mara Bell';
        const buildActiveInjectionSummary = () => '';
        const getCharacterSummary = () => '';
        const getPersonaSummary = () => '';
        const getChatSnapshot = () => roleplay;
        ${extractFunction('stripLong')}
        ${extractFunction('buildDiscoveryPrompt')}
        return buildDiscoveryPrompt('basic');
    `);
    const prompt = buildPrompt(memory, roleplay);
    assert.match(prompt, /Della Finn: Reads the floats/);
    assert.ok(prompt.includes(roleplay));
    assert.match(prompt, /use their latest roleplay location across focus, observation, and participants/);
    assert.match(prompt, /do not invent a trip or return/);
    assert.ok(prompt.indexOf(roleplay) < prompt.indexOf('Check each named participant against the last known position'));
});
