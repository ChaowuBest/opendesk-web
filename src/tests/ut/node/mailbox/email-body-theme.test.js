import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

test('email reader theme and template colors', { skip: process.env.OPENDESK_BROWSER_TESTS !== '1' }, async (t) => {
    const entry = new URL('../../../../main/applications/mailbox/renderer/email-body.js', import.meta.url);
    const bundle = await build({
        entryPoints: [fileURLToPath(entry)],
        bundle: true,
        format: 'iife',
        globalName: 'MailReader',
        write: false
    });
    const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setContent(`<style>
        body { background: white; color: #1f2937; }
        [data-theme=dark] body { background: #252526; color: #e4e4e4; }
    </style><div id="reader"></div>`);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const reader = page.locator('#reader');
    const setTheme = (theme) =>
        page.evaluate((mode) => {
            document.documentElement.dataset.theme = mode;
        }, theme);
    const setContent = (content) =>
        reader.evaluate((el, value) => window.MailReader.renderEmailBody(el, value), content);
    const color = (selector) => reader.locator(selector).evaluate((el) => getComputedStyle(el).color);

    const background = () => reader.evaluate((el) => getComputedStyle(el).backgroundColor);
    const clear = 'rgba(0, 0, 0, 0)';

    await t.test('only the reader background changes when the outer background is missing', async () => {
        await setTheme('light');
        await setContent({
            htmlContent: `<div style="color:#2c2c2c"><h1>Title</h1>
            <p style="color:#051e49;background:#d3e3fd">Card</p></div>`
        });
        assert.equal(await background(), clear);
        for (const theme of ['dark', 'light', 'dark']) {
            await setTheme(theme);
            assert.equal(await background(), theme === 'dark' ? 'rgb(255, 255, 255)' : clear);
            assert.equal(await color('h1'), 'rgb(44, 44, 44)');
            assert.equal(await color('p'), 'rgb(5, 30, 73)');
            assert.equal(
                await reader.locator('p').evaluate((el) => getComputedStyle(el).backgroundColor),
                'rgb(211, 227, 253)'
            );
        }
    });

    await t.test('markup with no declared default ink uses normal HTML black on the white surface', async () => {
        await setTheme('dark');
        await setContent({ htmlContent: '<h1 style="color:#2c2c2c">Title</h1><p>Message</p>' });
        assert.equal(await background(), 'rgb(255, 255, 255)');
        assert.equal(await color('p'), 'rgb(0, 0, 0)');
        assert.equal(await color('h1'), 'rgb(44, 44, 44)');
        await setTheme('light');
        assert.equal(await background(), clear);
        assert.equal(await color('p'), 'rgb(0, 0, 0)');
    });

    await t.test('authored outer backgrounds suppress the white fallback', async () => {
        await setTheme('dark');
        for (const htmlContent of [
            '<html style="background:#ddd"><body style="color:black">Content</body></html>',
            '<body bgcolor="#fafafa" style="color:black">Content</body>',
            '<div style="background:linear-gradient(white, #ddd);color:black">Content</div>',
            '<table bgcolor="#fafafa" style="color:black"><tr><td>Content</td></tr></table>',
            '<div style="background:rgba(250, 250, 250, 0.5)">Content</div>'
        ]) {
            await setContent({ htmlContent });
            assert.equal(await background(), clear, htmlContent);
        }
    });

    await t.test('transparent outer backgrounds get a white fallback regardless of text color', async () => {
        await setTheme('dark');
        for (const backgroundColor of ['transparent', 'rgba(255, 0, 0, 0)', 'oklch(1 0 0 / 0)']) {
            await setContent({
                htmlContent: `<div style="background-color:${backgroundColor};color:#eee">Light text</div>`
            });
            assert.equal(await background(), 'rgb(255, 255, 255)');
            assert.equal(await color('div'), 'rgb(238, 238, 238)');
        }
    });

    await t.test('template background rules and existing HTML sanitization are preserved', async () => {
        await setContent({
            htmlContent: `<head><style>body.notice { background:#f9fafd;color:#202124;margin:96px }</style></head>
            <body class="notice" onclick="void 0"><p>Message</p></body>`
        });
        assert.equal(await background(), clear);
        const body = reader.locator('body');
        assert.equal(await body.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(249, 250, 253)');
        assert.equal(await body.evaluate((el) => getComputedStyle(el).marginTop), '0px');
        assert.equal(await body.getAttribute('onclick'), null);
    });

    await t.test('plain text follows the theme and remains literal', async () => {
        await setContent({ textContent: '<b>Hello</b>\nWorld' });
        assert.equal(await reader.locator('div').textContent(), '<b>Hello</b>\nWorld');
        assert.equal(await background(), clear);
        assert.equal(await color('div'), 'rgb(228, 228, 228)');
        await setTheme('light');
        assert.equal(await color('div'), 'rgb(31, 41, 55)');
    });
});
