import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const fn = source.match(/function importMapState\(ctx\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(fn);

test('reading a legacy map hydrates one independent copy without queuing a save', () => {
    let saves = 0, clones = 0;
    const meta = { marauders_map_state: { map: { locations: [{ name: 'Example' }] } } };
    const sandbox = { ctx: { chatMetadata: meta }, METADATA_KEY:'rp_map_state', clone: value => { clones++; return structuredClone(value); }, scheduleSharedNotebookMigrationSave: () => saves++ };
    runInNewContext(fn + '\nimportMapState(ctx); importMapState(ctx);', sandbox);
    assert.equal(saves, 0);
    assert.equal(clones, 1);
    assert.deepEqual(meta.rp_map_state, meta.marauders_map_state);
    meta.rp_map_state.map.locations[0].name = 'Edited';
    assert.equal(meta.marauders_map_state.map.locations[0].name, 'Example');
    const loaded = JSON.parse(JSON.stringify(meta));
    sandbox.ctx.chatMetadata = loaded;
    runInNewContext(fn + '\nimportMapState(ctx);', sandbox);
    assert.equal(clones,1);
    assert.deepEqual(loaded,meta);
});
