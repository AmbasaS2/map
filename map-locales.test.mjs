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
