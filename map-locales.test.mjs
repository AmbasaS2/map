import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveMapUiLocale, getMapUiDictionary, formatMapUiTemplate } from './i18n/ui.mjs';
const source = readFileSync(new URL('./i18n/en.js', import.meta.url), 'utf8');
const en = JSON.parse(source.slice(source.indexOf('{'), source.lastIndexOf('}') + 1).replace(/,\s*}$/, '}'));
test('all translated dictionaries cover every existing English UI key', () => {
    for (const locale of ['ja-JP', 'zh-CN', 'zh-TW', 'es-MX']) {
        const dictionary = getMapUiDictionary(locale, en);
        assert.deepEqual(Object.keys(dictionary).sort(), Object.keys(en).sort());
        assert.ok(Object.values(dictionary).every(value => typeof value === 'string' && value.trim()));
        assert.notEqual(dictionary['지도'], en['지도']);
    }
});
test('locale aliases and unknown languages use the expected fallback', () => {
    for (const [input, expected] of Object.entries({ 'ko-KR': 'ko', 'ja_JP': 'ja', 'zh-Hant-HK': 'zh-tw', 'zh-Hans': 'zh-cn', 'es-AR': 'es', 'fr-FR': 'en' })) {
        assert.equal(resolveMapUiLocale(input), expected);
    }
    assert.equal(getMapUiDictionary('fr-FR', en), en);
});
test('dynamic UI templates retain arbitrary names and numeric values', () => {
    for (const locale of ['ko-KR','en','ja-JP','zh-CN','zh-TW','es-ES']) {
        const name = 'Name {1} / 서울';
        const label = formatMapUiTemplate(locale, 'notice', name, 'NPC-42');
        assert.ok(label.includes(name) && label.includes('NPC-42'));
        assert.ok(formatMapUiTemplate(locale, 'discoveries', 42).includes('42'));
    }
});

const index = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
function between(start, end) {
    const a = index.indexOf(start), b = index.indexOf(end, a + start.length);
    assert.ok(a >= 0 && b > a, start);
    return index.slice(a, b);
}
const supported = ['ko-KR','en','ja-JP','zh-CN','zh-TW','es-ES','fr-FR'];
function uiHarness(locale) {
    return new Function('getCurrentLocale','ENGLISH_UI','getMapUiDictionary','formatMapUiTemplate',
        between('function isKoreanMapLocale()', 'function getMapNarrativeLanguage(') +
        between('function localizeMapUiText(', 'const MAP_UI_TEXT_EXCLUSIONS') +
        between('function mapUserErrorMessage(', 'async function withLoader(') +
        between('function getEventRewardText(', 'function renderQuestReward(') +
        '\nreturn {localizeMapUiText,mapUiFormat,mapUserErrorMessage,getEventRewardText};'
    )(() => locale, en, getMapUiDictionary, formatMapUiTemplate);
}
test('unavailable quest rewards use the UI language and keep authored text', () => {
    for (const locale of supported) {
        const h = uiHarness(locale);
        const missing = h.localizeMapUiText('보상 정보 없음');
        assert.equal(h.getEventRewardText({}), missing);
        assert.equal(h.getEventRewardText({ reward: '보상 정보 없음' }), missing);
        assert.equal(h.getEventRewardText({ possibleReward: '황동 인장' }), '황동 인장');
    }
});
test('all static toast and loader notices have translations in each supported dictionary', () => {
    const fragments = [
        '지도 공용 수첩 저장소를 확인하지 못했습니다. 기존 데이터를 보호하기 위해 저장을 중단했습니다.',
        '위치 신호망을 갱신하는 동안에는 직전 기록을 복원할 수 없습니다.',
        '공용 수첩 파일 저장에 실패했습니다. 변경 내용을 보호하려면 다른 기기를 확인하고 다시 저장해 주세요.',
        '게임판을 새로 배치했습니다.', '현재 작전 구역의 위치 신호를 다시 확보했습니다.',
        '지도 새로고침이 완료되었습니다.', '이 장소만 다시 살피는 중...',
        '공용 수첩 저장소 오류', '공용 수첩 파일을 확인하지 못했습니다. 지도 데이터는 삭제되지 않았습니다.',
        '공용 수첩 저장소 확인 중...',
        "변경 내용을 저장하지 못했습니다. 다시 저장하거나 다른 기기의 변경을 확인해 주세요.",
        "인물 검색을 완료하지 못했습니다."
    ];
    for (const locale of supported) {
        const h = uiHarness(locale);
        for (const text of fragments) {
            const actual = h.localizeMapUiText(text);
            if (locale === 'ko-KR') assert.equal(actual, text);
            else {
                assert.notEqual(actual, text, locale + ': ' + text);
                assert.equal(actual, getMapUiDictionary(locale,en)[text]);
            }
        }
    }
});
test('dynamic notifications preserve names, numbers and placeholder-like user text', () => {
    const keys = ['checkSignal','findSignal','locationLimit','piecePlaced','signalShown','routeCardSaved',
        'trackFuture','refreshTracked','tileRefreshed','locationRefreshed','inspectTarget','inspectPiece',
        'inspectFootstep','actionFailed','profileNotFound','locationPeople'];
    const name = '검색 $& {1} / NPC';
    for (const locale of supported) {
        const h = uiHarness(locale);
        for (const key of keys) assert.ok(h.mapUiFormat(key,name).includes(name),locale+' '+key);
        assert.ok(h.mapUiFormat('showDiscoveryCount',name,42).includes(name));
        assert.ok(h.mapUiFormat('showDiscoveryCount',name,42).includes('42'));
        assert.ok(h.mapUiFormat('boardDiscoveries',42).includes('42'));
        assert.ok(h.mapUiFormat('requestTimeout',30000).includes('30000'));
    }
    for (const key of keys.filter(key => key !== 'locationPeople')) assert.ok(index.includes("mapUiFormat('"+key+"'"),key);
});
test('provider and storage failures display localized guidance rather than raw exceptions', () => {
    for (const locale of supported) {
        const h = uiHarness(locale);
        const cases = [
            [new Error('RAW PROVIDER MESSAGE'), h.localizeMapUiText('예기치 않은 오류가 발생했습니다. 디버그 로그를 확인해 주세요.')],
            [new Error('No message generated'), h.localizeMapUiText('모델 응답이 비어 있습니다.')],
            [new Error('403 Forbidden'), h.localizeMapUiText('연결 프로필 권한을 확인해 주세요.')],
            [Object.assign(new Error('raw provider'),{status:429}), h.mapUiFormat('httpError',429)],
            [new Error('Map notebook request failed (503, /private)'), h.mapUiFormat('httpError',503)],
            [new Error('Connection profile request timed out after 30000ms'), h.mapUiFormat('requestTimeout',30000)],
            [new Error('선택한 확장 전용 프로필을 찾을 수 없습니다: My Profile {0}'), h.mapUiFormat('profileNotFound','My Profile {0}')],
            [new Error('인물 상태를 저장하지 못했습니다.'), h.localizeMapUiText('인물 상태를 저장하지 못했습니다.')],
            [new Error('API 연결이 불안정합니다.'), h.localizeMapUiText('API 연결이 불안정합니다.')],
            [new Error('JSON parse error'), h.localizeMapUiText('모델 응답을 지도 형식으로 읽지 못했습니다.')]
        ];
        for (const [error, expected] of cases) assert.equal(h.mapUserErrorMessage(error),expected,locale);
        assert.equal(h.mapUserErrorMessage(new Error('JSON parse error'),false),
            h.localizeMapUiText('모델 응답 형식을 읽지 못했습니다.'));
    }
    const loader=between('async function withLoader(', 'function showBonbonToast(');
    assert.ok(loader.includes('mapUserErrorMessage(error, options.renderFailurePanel !== false)'));
    assert.ok(loader.includes("pushDebugLog('loader.error', String(error?.message || error || ''), error)"));
});
