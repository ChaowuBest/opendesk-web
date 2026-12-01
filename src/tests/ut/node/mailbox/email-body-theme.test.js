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
        mailbox-email-body { display: block; }
    </style><mailbox-email-body></mailbox-email-body>`);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => customElements.define('mailbox-email-body', window.MailReader.MailboxEmailBody));
    const reader = page.locator('mailbox-email-body');
    const setTheme = (theme) =>
        page.evaluate((mode) => {
            document.documentElement.dataset.theme = mode;
        }, theme);
    const setContent = (content) => reader.evaluate((el, value) => el.setContent(value), content);
    const color = (selector) => reader.locator(selector).evaluate((el) => getComputedStyle(el).color);

    await t.test('transparent heading follows the theme while nested cards keep their ink', async () => {
        await setTheme('light');
        await setContent({
            htmlContent: `<div id="heading" style="color:#2c2c2c!important">Heading
            <div id="card" style="background-color:#d3e3fd">Card</div>
            <a id="link" style="color:#92baff" href="#heading">Link</a>
            <span id="preheader" style="color:transparent">Hidden preview</span>
        </div>`
        });
        assert.equal(await color('#heading'), 'rgb(44, 44, 44)');
        await setTheme('dark');
        assert.equal(await color('#heading'), 'rgb(228, 228, 228)');
        assert.equal(await color('#card'), 'rgb(44, 44, 44)');
        assert.equal(await color('#link'), 'rgb(146, 186, 255)');
        assert.equal(await color('#preheader'), 'rgba(0, 0, 0, 0)');
        await setTheme('light');
        assert.equal(await color('#heading'), 'rgb(44, 44, 44)');
        assert.equal(
            await reader.locator('#heading').evaluate((el) => el.style.getPropertyPriority('color')),
            'important'
        );
    });

    await t.test('opening a message in dark mode preserves the sanitized body background', async () => {
        await setTheme('dark');
        for (const attr of ['bgcolor="#ffffff"', 'style="background-color:white"']) {
            await setContent({
                htmlContent: `<html><body ${attr} onclick="void 0">
                <p id="ink" style="color:#202124">Body text</p><p id="default">Default ink</p>
            </body></html>`
            });
            assert.equal(await reader.locator('body').count(), 1);
            assert.equal(
                await reader.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor),
                'rgb(255, 255, 255)'
            );
            assert.equal(await reader.locator('body').getAttribute('onclick'), null);
            assert.equal(await color('#ink'), 'rgb(32, 33, 36)');
            assert.equal(await color('#default'), 'rgb(0, 0, 0)');
        }
    });

    await t.test('template styles supply body colors without changing reader layout', async () => {
        await setContent({
            htmlContent: `<html><head><style>
            body.notice { background: #f9fafd; color: #202124; margin: 96px; }
            :host { padding: 72px; color: #990011; }
            @media (min-width: 1px) { .card { color: #051e49; background: #d3e3fd; } }
        </style></head><body class="notice"><p id="message">Message</p><p class="card">Card</p></body></html>`
        });
        assert.equal(
            await reader.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor),
            'rgb(249, 250, 253)'
        );
        assert.equal(await color('#message'), 'rgb(32, 33, 36)');
        assert.equal(await color('.card'), 'rgb(5, 30, 73)');
        assert.equal(await reader.locator('body').evaluate((el) => getComputedStyle(el).marginTop), '0px');
        assert.equal(await reader.evaluate((el) => getComputedStyle(el).paddingTop), '0px');
        assert.equal(await reader.evaluate((el) => getComputedStyle(el).color), 'rgb(228, 228, 228)');
    });

    await t.test('translucent surfaces use the underlying color and gradients keep authored ink', async () => {
        await setContent({
            htmlContent: `<div style="background:rgba(255,255,255,0.06)">
            <span id="account" style="color:rgba(20,20,20,0.8)">Account</span></div>
            <p id="badge" style="background:linear-gradient(white, lightblue);color:#202124">Badge</p>`
        });
        assert.equal(await color('#account'), 'rgb(228, 228, 228)');
        assert.equal(await color('#badge'), 'rgb(32, 33, 36)');
    });

    await t.test('plain text follows theme and remains literal', async () => {
        await setContent({ textContent: '<b>Hello</b>\nWorld' });
        assert.equal(await reader.locator('div').textContent(), '<b>Hello</b>\nWorld');
        assert.equal(await color('div'), 'rgb(228, 228, 228)');
        await setTheme('light');
        assert.equal(await color('div'), 'rgb(31, 41, 55)');
    });
});
