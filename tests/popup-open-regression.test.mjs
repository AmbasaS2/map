import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../index.js',import.meta.url),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)+1));
test('map opening exposes a close action before reading storage and rejects stale reopen',()=>{
 const open=section('async function openMap()','function closeMap(');
 assert.ok(open.indexOf("close.classList.remove('mma-hidden')")<open.indexOf('await ensureNotebookStorage(owner)'));
 assert.match(open,/overlay\.mmaOpenTicket===ticket/);
 assert.match(open,/if\(!current\(\)\)return;/);
 assert.match(section('function closeMap(','function setBusy('),/delete overlay\.mmaOpenTicket/);
});
test('notebook only builds open sections and wires each action once',()=>{
 const notebook=section('function renderNotebookPanel()','let visibleTrackedRouteKey');
 assert.ok(notebook.indexOf('panel.innerHTML')<notebook.indexOf('const renderers='));
 assert.match(notebook,/if\(!section.open\|\|!section.isConnected/);
 assert.match(notebook,/section\.removeEventListener\('toggle',hydrate\)/);
 assert.equal((notebook.match(/wireRecommendationButtons\(section\)/g)||[]).length,1);
 assert.doesNotMatch(notebook,/querySelectorAll\('\[data-event-action\]'\)/);
});
test('reset dialog appears before full storage enumeration',()=>{
 const reset=section('async function openStoredCharacterNotebookResetPopup()','\n}');
 assert.match(reset,/onOpen:\(\)=>\{void hydrate\(\);\}/);
 assert.match(reset,/closed\|\|!popup\.dlg.open/);
 assert.match(reset,/onClosing:.*ready&&!!select.value/);
});
