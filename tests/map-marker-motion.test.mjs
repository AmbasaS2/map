import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const browser = [process.env.MAP_TEST_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium',
    '/usr/bin/chromium-browser', '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

test('person marker motion uses legacy keyframes, stops for packing, respects reduced motion, and clues stay static', { skip: !browser && 'Set MAP_TEST_CHROME to a Chromium executable' }, () => {
    const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
    const harness = `
const check = (ok, message) => { if (!ok) throw Error(message); };
const name = (el, pseudo) => getComputedStyle(el, pseudo).animationName;
const canvas = document.getElementById('mma-map-canvas');
const win = document.getElementById('mma-window');
const person = document.getElementById('person');
const dot = document.getElementById('dot');
const discovery = document.getElementById('discovery').firstElementChild;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
function checkMotion(el, expected, duration) {
    check(name(el) === expected, 'wrong animation: ' + name(el) + ' expected ' + expected);
    const animation = el.getAnimations().find(a => a.animationName === expected);
    check(animation, 'missing animation object: ' + expected);
    animation.pause();
    animation.currentTime = 0;
    const before = getComputedStyle(el).transform;
    animation.currentTime = duration / 2;
    const after = getComputedStyle(el).transform;
    check(before !== after, 'transform did not move: ' + expected);
}
try {
    for (const theme of ['marauder', 'modern', 'around']) {
        win.className = 'mma-theme-' + theme;
        dot.className = theme === 'modern' ? 'mma-tracker-dot' : 'mma-person-mark';
        if (reduced) {
            check(name(person) === 'none' && name(discovery) === 'none', 'reduced-motion marker still animated: ' + theme);
            if (theme === 'modern') {
                check(name(dot) === 'none', 'reduced-motion tracker still animated');
                check(getComputedStyle(dot, '::after').content === 'none', 'reduced-motion pulse ring still visible');
            }
        } else {
            checkMotion(person, theme === 'modern' ? 'mma-tracker-float' : 'mma-step', theme === 'modern' ? 2600 : 1900);
            check(name(discovery) === 'none', 'discovery icon must remain static: ' + theme);
            check(name(discovery.parentElement) === 'none', 'discovery marker must remain static: ' + theme);
            if (theme === 'modern') {
                checkMotion(dot, 'mma-modern-signal-pulse', 1800);
                check(name(dot, '::after') === 'mma-modern-signal-ring', 'missing radar ring');
            }
        }
        canvas.classList.add('mma-marker-measuring');
        check(name(person) === 'none' && name(discovery) === 'none', 'packing animated: ' + theme);
        const matrix = new DOMMatrix(getComputedStyle(person).transform);
        check(matrix.a === 1 && matrix.b === 0 && matrix.c === 0 && matrix.d === 1, 'packing bounds are rotated or scaled');
        if (theme === 'modern') check(name(dot) === 'none' && name(dot, '::after') === 'none', 'packing tracker animated');
        canvas.classList.remove('mma-marker-measuring');
        if (!reduced) check(name(person) !== 'none' && name(discovery) === 'none', 'person motion or static discovery regressed: ' + theme);
        canvas.classList.add('mma-hide-people', 'mma-hide-discoveries');
        check(getComputedStyle(person).display === 'none' && getComputedStyle(discovery.parentElement).display === 'none', 'marker visibility regression');
        canvas.classList.remove('mma-hide-people', 'mma-hide-discoveries');
    }
    document.body.dataset.result = reduced ? 'reduced-pass' : 'motion-pass';
} catch (error) {
    document.body.dataset.result = 'fail';
    document.getElementById('result').textContent = error.stack || String(error);
}
`;
    const dir = mkdtempSync(join(tmpdir(), 'map-motion-test-'));
    try {
        const html = join(dir, 'test.html');
        writeFileSync(html, '<!doctype html><meta charset="utf-8"><style>' + css +
            '</style><body><div id="mma-window"><div id="mma-map-canvas" class="mma-map-canvas">' +
            '<button id="person" class="mma-footstep" style="left:50%;top:50%"><span id="dot" class="mma-person-mark">👣</span><em>Test person</em></button>' +
            '<button id="discovery" class="mma-discovery-marker" style="left:70%;top:70%"><span>✉️</span></button>' +
            '</div></div><pre id="result"></pre><script>' + harness + '</script>');
        for (const reduced of [false, true]) {
            const args = ['--headless=new', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
                '--user-data-dir=' + join(dir, reduced ? 'reduced' : 'motion'),
                '--virtual-time-budget=4000', '--dump-dom', pathToFileURL(html).href];
            if (process.getuid?.() === 0) args.unshift('--no-sandbox');
            if (reduced) args.unshift('--force-prefers-reduced-motion');
            const result = spawnSync(browser, args, { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
            assert.equal(result.status, 0, result.error?.message || result.stderr?.slice(-2000));
            const failure = result.stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
            assert.ok(result.stdout.includes('data-result="' + (reduced ? 'reduced-pass' : 'motion-pass') + '"'), failure || 'Browser motion test did not finish');
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
