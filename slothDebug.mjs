// Local, bounded diagnostics. No host subscriptions, storage or console interception.
const MAX_RECORDS = 200;
const MAX_CHARS = 96 * 1024;
const REASONS = new Set(['protected-anchors','output-wrapper','protected-tokens','numbers','missing-text','punctuation','line-structure','title-delimiters','keyword-count','empty','invalid-json','timeout','aborted','swipe-source-unavailable','no-mes-and-no-msg','empty-text','invalid-message-id','runaway-repetition','unsupported-invented-kinship','coverage-all','empty-filter','all','filtered','adaptive','native','budget-only','strict','balanced','generous','lenient','bonus','preparing','running','retry','ready','done','cancelled','failed','error','success','partial','content','comment','key','keysecondary','main','selected','google','ai','profile','deepl','google-translate','openai','kobold','standalone','editor','manual','automatic','open','original','translation','ko','en','AbortError','TypeError','SyntaxError','RangeError','Error','NetworkError','TimeoutError','NotAllowedError']);
const SAFE_FIELD = /^(?:count|total|length|size|duration|elapsedMs|requestMs|idx|start|end|from|to|status|statusCode|reason|issues|field|mode|phase|preset|kind|level|source|operation|scope|engine|sideSaved|hiddenMessages|partialSelected|errorName|errorCode|version|success|succeeded|partial|failed|skipped|review|independent|automatic|onOpen|missingOnly|complete|incomplete|enabled|preview|has\w+|is\w+|\w*(?:Count|Length|Tokens|Ms|Entries|Batches|Requests|Chars|Parts|Size)|selected|accepted|injected|assessed|unassessed|processed|eligible|candidates|activated|dropped|locations|events|footsteps|rooms|messages|trackedPeople|discoveries|managedItems|recommendations|sourceLength|resultLength|domLen|msgLen|swipeId|rawId|tokenCount|retry|pieces|warning|rejected|inputTokens|outputTokens|recovered|corrections|restored|autoFix|matched|nativeCount|truncated|promptLimited|skippedOnlyWhenSpeaking|budget|used|limit)$/;
function safeCode(value) {
    return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(value) ? value : 'diagnostic';
}
function safeDetails(input) {
    const out = {};
    if (!input || typeof input !== 'object') return out;
    for (const [key, value] of Object.entries(input).slice(0, 48)) {
        if (!SAFE_FIELD.test(key)) continue;
        if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) out[key] = value;
        else if (typeof value === 'string' && REASONS.has(value)) out[key] = value;
        else if (key === 'issues') {
            const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
            const codes = [...new Set(items.filter(item => REASONS.has(item)))].slice(0, 12);
            if (codes.length) out.issues = codes;
            if (items.length) out.issueCount = items.length;
        }
    }
    return out;
}
function levelFor(type) {
    return /(?:^|[._-])(?:error|failed|failure|exception)(?:$|[._-])/i.test(type) ? 'error'
        : /review|warn|retry|cancel|discard|conflict|missing|stale|fallback|incomplete/i.test(type) ? 'warning' : 'info';
}
export function createSlothDebugLog(extension, version) {
    const records = [];
    let size = 0;
    let discarded = 0;
    const record = (type, details, level) => {
        try {
            const code = safeCode(type);
            const data = safeDetails(details);
            const severity = ['info','warning','error'].includes(level) ? level : levelFor(code);
            const signature = JSON.stringify([code, severity, data]);
            const last = records.at(-1);
            const time = new Date().toISOString();
            if (last?.signature === signature) {
                last.entry.count = Math.min(Number.MAX_SAFE_INTEGER, last.entry.count + 1);
                last.entry.lastAt = time;
                return;
            }
            const entry = { at: time, lastAt: time, type: code, level: severity, count: 1, data };
            const weight = signature.length + 256;
            records.push({ entry, signature, weight });
            size += weight;
            while (records.length > MAX_RECORDS || size > MAX_CHARS) {
                size -= records.shift().weight;
                discarded++;
            }
        } catch { /* diagnostics must never interrupt host work */ }
    };
    const get = () => records.map(({entry}) => ({ ...entry, data: { ...entry.data, ...(entry.data.issues ? {issues: [...entry.data.issues]} : {}) } }));
    return {
        record, get,
        error(type, error, data, level = 'error') {
            record(type, { ...data, errorName: error?.name, statusCode: typeof error?.status === 'number' ? error.status : error?.statusCode }, level);
        },
        clear() { records.length = 0; size = 0; discarded = 0; },
        dump() { return JSON.stringify({ extension, version, time: new Date().toISOString(), discarded, logs: get() }, null, 2); },
    };
}

export async function copySlothDebugText(text, doc = document, within = null) {
    try {
        if (doc.defaultView?.navigator?.clipboard?.writeText) {
            await doc.defaultView.navigator.clipboard.writeText(text);
            return true;
        }
    } catch {}
    const area = doc.createElement('textarea');
    area.value = text;
    area.readOnly = true;
    area.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none;width:1px;height:1px;';
    try {
        // A dialog may be modal. Keep the clipboard fallback inside the active dialog.
        (within?.isConnected ? within : doc.activeElement?.closest?.('dialog[open]') || doc.querySelector('dialog[open]:last-of-type') || doc.body).append(area);
        area.focus(); area.select(); area.setSelectionRange(0, text.length);
        return doc.execCommand?.('copy') === true;
    } catch { return false; }
    finally { area.remove(); }
}

const WORDS = {
    ko: ['디버그 로그','전체','일반','경고','오류','새로고침','로그 복사','로그 비우기','기록이 없습니다.','로그를 복사했습니다.','자동 복사가 막혔습니다. 아래 내용을 직접 복사해주세요.','로그를 비웠습니다.','닫기','디버그 로그 창을 열지 못했습니다.'],
    en: ['Debug logs','All','Info','Warning','Error','Refresh','Copy logs','Clear logs','No logs yet.','Logs copied.','Automatic copy failed. Copy the text below.','Logs cleared.','Close','Could not open debug logs.'],
};
// The host owns the modal lifecycle, focus, keyboard handling, and stacking.
const activePopups = new WeakMap();
function debugLocale(doc, getLocale) {
    let value;
    try { value = getLocale?.() || doc.defaultView?.SillyTavern?.getContext?.()?.getCurrentLocale?.(); } catch {}
    const lang = String(value || doc.documentElement.lang || doc.defaultView?.navigator?.language || 'en').replaceAll('_','-');
    try { return Intl.getCanonicalLocales(lang)[0] || 'en'; } catch { return 'en'; }
}

function buildDebugContent(doc, log, lang) {
    const w = WORDS[lang.toLowerCase().startsWith('ko') ? 'ko' : 'en'];
    const el = (tag, text, parent) => {
        const node = doc.createElement(tag);
        if (text) node.textContent = text;
        parent?.append(node);
        return node;
    };
    const body = el('div');
    body.dataset.slothDebugContent = 'true';
    body.style.cssText = 'display:flex;flex-direction:column;gap:10px;width:100%;min-width:0;box-sizing:border-box;text-align:left;';
    const title = el('h3', '', body);
    title.style.cssText = 'margin:0;display:flex;align-items:center;gap:7px;';
    const icon = el('i', '', title);
    icon.className = 'fa-solid fa-bug'; icon.setAttribute('aria-hidden','true');
    title.append(doc.createTextNode(w[0]));
    const counts = el('small','',body);
    const filters = el('div','',body);
    filters.setAttribute('role','group'); filters.setAttribute('aria-label',w[0]);
    filters.style.cssText = 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;';
    const button = (label,parent,action) => {
        const b=el('button',label,parent);
        b.type='button'; b.className='menu_button';
        b.style.cssText='box-sizing:border-box;width:100%;min-width:0;margin:0;padding:4px 2px;min-height:32px;font-size:.88em;white-space:normal;';
        b.addEventListener('click',action);
        return b;
    };
    let level = 'all';
    const filterButtons = ['all','info','warning','error'].map((value,i)=>{
        const b=button(w[i+1],filters,()=>{level=value;render();});
        b.dataset.slothDebugFilter=value;
        return b;
    });
    const empty=el('div',w[8],body);
    empty.className='text_pole';
    empty.dataset.slothDebugEmpty='true';
    empty.setAttribute('role','status');
    empty.style.cssText='display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:100%;min-width:0;height:min(120px,25vh);min-height:56px;max-height:30dvh;margin:0;text-align:center;font-size:.9em;';
    const output=el('textarea','',body);
    output.readOnly=true; output.rows=10; output.className='text_pole';
    output.setAttribute('aria-label',w[0]);
    output.style.cssText='box-sizing:border-box;width:100%;min-width:0;max-width:100%;height:clamp(120px,38vh,340px);max-height:42dvh;font-family:monospace;font-size:.85em;resize:none;white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;margin:0;';
    const actions=el('div','',body);
    actions.style.cssText='display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;';
    const status=el('small','',body); status.setAttribute('aria-live','polite');
    function setEmptyState(isEmpty){
        empty.style.display=isEmpty?'flex':'none';
        output.style.display=isEmpty?'none':'block';
    }
    function render(){
        const entries=log.get();const sum=(kind)=>entries.reduce((n,e)=>n+(!kind||e.level===kind?e.count:0),0);
        counts.textContent=w[1]+' '+sum()+' / '+w[3]+' '+sum('warning')+' / '+w[4]+' '+sum('error');
        for(const b of filterButtons){
            const selected=b.dataset.slothDebugFilter===level;
            b.setAttribute('aria-pressed',String(selected));
            b.classList.toggle('menu_button_default',selected);
        }
        const rows=entries.filter(e=>level==='all'||e.level===level);
        setEmptyState(rows.length===0);
        output.value=rows.length?rows.map(e=>new Date(e.at).toLocaleTimeString(lang,{hour12:false})+' '+e.level+' '+e.type+(e.count>1?' x'+e.count:'')+(Object.keys(e.data).length?' '+JSON.stringify(e.data):'')).join('\n'):'';
        output.scrollTop=0;
        status.textContent='';
    }
    function showManualCopy(text) {
        setEmptyState(false);
        status.textContent=w[10];
        output.value=text;
        output.focus();output.select();output.setSelectionRange(0,text.length);
    }
    button(w[5],actions,render);
    let copying=false;
    button(w[6],actions,async()=>{
        if(copying)return;
        copying=true;
        try {
            const text=log.dump();
            const ok=await copySlothDebugText(text,doc,body.closest('dialog'));
            if(!body.isConnected)return;
            if(ok) status.textContent=w[9]; else showManualCopy(text);
        } finally {copying=false;}
    });
    button(w[7],actions,()=>{log.clear();render();status.textContent=w[11];});
    render();
    return {body,showManualCopy,w};
}

export async function openSlothDebugPopup(log, {doc=document, getPopup, getLocale, initialCopyText} = {}) {
    if(activePopups.has(log))return false;
    const api=getPopup?.() || doc.defaultView?.SillyTavern?.getContext?.();
    if(typeof api?.Popup!=='function' || api.POPUP_TYPE?.TEXT===undefined)return false;
    const lang=debugLocale(doc,getLocale);
    const content=buildDebugContent(doc,log,lang);
    activePopups.set(log,true);
    try {
        const popup=new api.Popup(content.body,api.POPUP_TYPE.TEXT,'',{
            okButton:content.w[12],cancelButton:false,
            wider:true,leftAlign:true,allowVerticalScrolling:true,
            onOpen:()=>{if(initialCopyText)content.showManualCopy(initialCopyText);},
        });
        if(popup.dlg){
            popup.dlg.classList.add('sloth-debug-popup');
            popup.dlg.style.width='min(560px,92vw)';
            popup.dlg.style.maxWidth='92vw';
            popup.dlg.style.minWidth='0';
            popup.dlg.style.maxHeight='80vh';
            popup.dlg.style.maxHeight='80dvh';
            popup.dlg.setAttribute('aria-label',content.w[0]);
        }
        await popup.show();
        return true;
    } finally {activePopups.delete(log);}
}

// Mount a small native-themed button, never an inline log panel.
export function mountSlothDebugPanel(host,log,{getPopup,getLocale,beforeOpen}={}){
    if(!host||host.querySelector(':scope > [data-sloth-debug]'))return;
    const doc=host.ownerDocument;
    const w=WORDS[debugLocale(doc,getLocale).toLowerCase().startsWith('ko')?'ko':'en'];
    const button=doc.createElement('button');
    button.type='button';button.className='menu_button';
    button.dataset.slothDebug='true';
    button.setAttribute('aria-haspopup','dialog');
    button.style.cssText='display:flex;align-items:center;justify-content:center;gap:5px;width:auto;max-width:100%;min-height:30px;min-width:0;box-sizing:border-box;margin:6px 0 0 auto;padding:3px 9px;font-size:.88em;opacity:.85;';
    const icon=doc.createElement('i');icon.className='fa-solid fa-bug';icon.setAttribute('aria-hidden','true');
    button.append(icon,doc.createTextNode(w[0]));
    button.addEventListener('click',async()=>{
        if(activePopups.has(log))return;
        try {
            beforeOpen?.();
            const opened=await openSlothDebugPopup(log,{doc,getPopup,getLocale});
            if(!opened)doc.defaultView?.toastr?.error?.(w[13]);
        } catch(error) {
            log.error('debug.popup.failed',error);
            doc.defaultView?.toastr?.error?.(w[13]);
        }
    });
    host.append(button);
    return button;
}

export const slothDebug = createSlothDebugLog("Map", "3.2.31");
