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

export async function copySlothDebugText(text, doc = document) {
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
        (doc.querySelector('dialog[open]:last-of-type') || doc.body).append(area);
        area.focus(); area.select(); area.setSelectionRange(0, text.length);
        return doc.execCommand?.('copy') === true;
    } catch { return false; }
    finally { area.remove(); }
}

const WORDS = {
    ko: ['디버그 로그','전체','일반','경고','오류','새로고침','로그 복사','로그 비우기','기록이 없습니다.','로그를 복사했습니다.','자동 복사가 막혔습니다. 아래 내용을 직접 복사해주세요.','로그를 비웠습니다.'],
    en: ['Debug logs','All','Info','Warning','Error','Refresh','Copy logs','Clear logs','No logs yet.','Logs copied.','Automatic copy failed. Copy the text below.','Logs cleared.'],
};
export function mountSlothDebugPanel(host, log, { locale, open = false } = {}) {
    if (!host || host.querySelector(':scope > [data-sloth-debug]')) return;
    const doc = host.ownerDocument;
    const lang = String(locale || doc.documentElement.lang || doc.defaultView?.navigator?.language || 'en').toLowerCase();
    const w = WORDS[lang.startsWith('ko') ? 'ko' : 'en'];
    const el = (tag, text, parent) => {
        const node = doc.createElement(tag);
        if (text) node.textContent = text;
        parent?.append(node);
        return node;
    };
    const details = el('details', '', host);
    details.dataset.slothDebug = 'true';
    details.style.cssText = 'width:100%;min-width:0;box-sizing:border-box;margin-top:6px;';
    const summary = el('summary', '', details);
    summary.style.cssText = 'cursor:pointer;text-align:right;font-size:.85em;opacity:.72;min-height:28px;line-height:28px;';
    const icon = el('i', '', summary);
    icon.className = 'fa-solid fa-bug'; icon.setAttribute('aria-hidden','true');
    summary.append(doc.createTextNode(' ' + w[0]));
    let render;
    function ensureBody() {
        if (render) return;
        const body = el('div', '', details);
        body.style.cssText = 'display:flex;flex-direction:column;gap:6px;min-width:0;padding:5px 0;';
        const controls = el('div', '', body);
        controls.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;';
        const counts = el('small','',controls);
        counts.style.flex = '1 1 auto';
        const select = el('select','',controls);
        select.className = 'text_pole'; select.setAttribute('aria-label', w[0]);
        select.style.cssText = 'width:auto;max-width:100%;min-width:0;';
        ['all','info','warning','error'].forEach((value,i)=>{ const opt=el('option',w[i+1],select);opt.value=value; });
        const button = (label,parent,action) => {
            const b=el('button',label,parent);b.type='button';b.className='menu_button';b.style.cssText='min-width:0;width:auto;flex:1 1 auto;';
            b.addEventListener('click',action);return b;
        };
        button(w[5],controls,()=>render());
        const output=el('textarea','',body);
        output.readOnly=true;output.rows=7;output.className='text_pole';
        output.setAttribute('aria-label',w[0]);
        output.style.cssText='box-sizing:border-box;width:100%;min-width:0;max-width:100%;font-family:monospace;font-size:.82em;resize:vertical;white-space:pre-wrap;overflow-wrap:anywhere;';
        const actions=el('div','',body);actions.style.cssText='display:flex;flex-wrap:wrap;gap:6px;';
        const status=el('small','',body);status.setAttribute('aria-live','polite');
        render=()=>{
            const entries=log.get();const sum=(level)=>entries.reduce((n,e)=>n+(!level||e.level===level?e.count:0),0);
            counts.textContent=w[1]+' '+sum()+' / '+w[3]+' '+sum('warning')+' / '+w[4]+' '+sum('error');
            const rows=entries.filter(e=>select.value==='all'||e.level===select.value);
            output.value=rows.length?rows.map(e=>new Date(e.at).toLocaleTimeString(lang,{hour12:false})+' '+e.level+' '+e.type+(e.count>1?' x'+e.count:'')+(Object.keys(e.data).length?' '+JSON.stringify(e.data):'')).join('\n'):w[8];
        };
        select.addEventListener('change',render);
        button(w[6],actions,async()=>{
            const text=log.dump();
            const ok=await copySlothDebugText(text,doc);
            status.textContent=ok?w[9]:w[10];
            if (!ok){output.value=text;output.focus();output.select();output.setSelectionRange(0,text.length);}
        });
        button(w[7],actions,()=>{log.clear();render();status.textContent=w[11];});
    }
    details.addEventListener('toggle',()=>{if(details.open){ensureBody();render();}});
    if(open){details.open=true;ensureBody();render();}
    return details;
}

export const slothDebug = createSlothDebugLog("Map", "3.2.29");
