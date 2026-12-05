/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

/**
 * GitCode / AtomGit hint 定义。
 *
 * AtomGit（atomgit.com）与 GitCode（gitcode.com）是同一套站点的两个域名，
 * 页面结构完全一致，因此两个域名共用同一套动作实现。
 *
 * - PR 详情页 / 讨论页（<host>/<owner>/<repo>/pull/<n>[/discuss]）：
 *   AddComment、RemoveComment、AddLabel、ListLabels、RemoveLabel、ClosePullRequest；
 * - Issue 详情页（<host>/<owner>/<repo>/issues/<n>）：
 *   AddComment、RemoveComment、AddLabel、ListLabels、RemoveLabel、CloseIssue。
 *
 * 页面结构说明（均为实测结论）：
 *
 * 评论：
 * 1. PR 评论区由「折叠态输入框 + 隐藏的 CodeMirror 编辑器」两段组成，
 *    `.add-discussion-editor` 带 `hidden` class；展开逻辑绑在 Vue 组件上，
 *    纯合成事件（pointerdown/mousedown/click、focus）不会让它切换状态，
 *    因此交互展开失败后直接去掉 hidden 兜底。
 *    Issue 页的评论框本身就是展开的，不需要这一步。
 * 2. 正文是 CodeMirror 6，直接改 textContent 不会同步编辑器内部状态，
 *    优先用 paste 事件（多行文本最可靠），再退回 execCommand 与 InputEvent。
 * 3. 发送按钮 `.comment-editor__submit` 下有「发送评论」与「取消」两个按钮，
 *    按文本匹配而不能按位置取——误点取消会清空已填内容。
 *
 * Label：
 * 4. Issue 页与 PR 页的侧栏组件不同：Issue 页是 `.aside-label-set`（齿轮按钮
 *    `.aside-set-gear`），PR 页是 `.set-skeleton`（按钮 `.aside-set-btn`），
 *    两者都通过 aria-label="Label" 标识。
 * 5. 弹窗内每个 label 是一个 `.custom-option`，选中状态由内部 svg 的
 *    `visibility` 表示（`visible` = 已勾选）。
 * 6. 点击选项只改本地状态，真正的写请求在弹窗关闭时才发出：
 *    `PUT /issuepr/api/v1/issue/<owner>/<repo>/issues/<n>`，
 *    body 形如 `{"labels":"a,b","enterprise_labels":[]}`，无 label 时 `labels:0`。
 *    因此每次改动后必须关闭弹窗，否则不会落库。
 * 7. `web-api.gitcode.com` 带 CORS 限制，页面内直接 fetch 会被拒。所有 label
 *    操作只能走 UI 点击，不能改调接口。
 */

const POINTER_CLICK_SNIPPET = `const pointerClick = (el) => {
    const r = el.getBoundingClientRect();
    const base = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: r.left + r.width / 2,
        clientY: r.top + r.height / 2,
        button: 0,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true
    };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...base, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup', { ...base, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
};`;

/**
 * 登录态与权限探测，供所有写操作共用。
 *
 * 每个动作都是独立的一次 eval，变量无法跨调用复用，因此以字符串常量拼接。
 *
 * 登录态判断依据的是页面自身的渲染结果，而不是 cookie：两个域名共用同一套
 * 账号 cookie，但只有当前域名真正登录过才有 `c_gitcode_um`；未登录时顶栏
 * 会渲染「登录 / 注册」按钮，这是更可靠的信号。
 */
const PAGE_STATE_SNIPPET = `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
const visible = (el) => !!el && el.getBoundingClientRect().height > 0;

const isLoggedIn = () => {
    const hasAuthEntry = [...document.querySelectorAll('button, a')].some((el) => {
        const text = norm(el.innerText || '');
        return text === '登录' || text === '注册';
    });
    if (hasAuthEntry) return false;
    return !!document.querySelector('.devui-avatar, .g-avatar');
};

// 写操作拿不到入口时统一走这里：未登录与无权限在 DOM 上表现一致
// （按钮根本不渲染），只能靠登录态区分，因此错误信息必须给出下一步
const writeBlockedError = (what) => {
    if (!isLoggedIn()) {
        return new Error(
            'not logged in on ' + location.hostname + ': gitcode.com and atomgit.com keep separate login sessions, finish logging in on ' + location.hostname + ' and retry'
        );
    }
    return new Error(
        'no permission to ' + what + ' on ' + location.hostname + ': the account is logged in but cannot edit this PR / Issue, or the page has not finished loading'
    );
};

// 状态胶囊（已开启 / 已关闭 / 已合并）。PR 与 Issue 都渲染在 .head-state 里，
// 但内层多包一层 div，因此不能用「叶子节点」判断，只能比对文本本身。
// 事件流里的「关闭了 pull request」不含「已」字，不会误命中。
const statusChip = () => {
    const chip = [...document.querySelectorAll('.head-state, .issue-status, .head-state__text')].find((el) =>
        /^(已开启|已关闭|已合并)$/.test(norm(el.innerText || ''))
    );
    return chip ? norm(chip.innerText) : '';
};

const isClosed = () => {
    const status = statusChip();
    if (status) return status !== '已开启';
    // 状态胶囊缺失（页面仍在渲染）时退回按钮形态判断
    return [...document.querySelectorAll('button')].some((b) => /^重新打开/.test(norm(b.innerText || '')));
};`;

const GITCODE_ADD_COMMENT_FN = `async (args) => {
    const text = args && typeof args.content === 'string' ? args.content.trim() : '';
    if (!text) throw new Error('content is required');
    ${PAGE_STATE_SNIPPET}
    const editorShell = () => document.querySelector('.add-discussion-editor');
    const cmContent = () => {
        const shell = editorShell();
        const root = shell || document;
        return root.querySelector('.cm-content');
    };
    const cmText = () => {
        const content = cmContent();
        return content ? (content.innerText || '').replace(/\\u200b/g, '').trim() : '';
    };
    const normalize = (s) => s.replace(/\\r\\n/g, '\\n').trim();

    ${POINTER_CLICK_SNIPPET}

    // 1. PR 页评论区默认折叠：先走页面交互，失败再直接摘掉 hidden 兜底。
    //    Issue 页的评论框本身可见，这里会直接跳过。
    if (!visible(cmContent())) {
        const targets = [
            document.querySelector('.add-discussion-collapsed-input'),
            document.querySelector('.add-discussion-collapsed'),
            document.querySelector('.add-discussion-layout')
        ].filter(Boolean);
        for (const el of targets) {
            pointerClick(el);
            if (typeof el.focus === 'function') {
                try { el.focus(); } catch (err) { /* 非可聚焦元素，忽略 */ }
            }
            await sleep(350);
            if (visible(cmContent())) break;
        }
    }
    if (!visible(cmContent())) {
        const shell = editorShell();
        if (shell) {
            shell.classList.remove('hidden');
            const collapsed = document.querySelector('.add-discussion-collapsed');
            if (collapsed) collapsed.style.display = 'none';
            await sleep(250);
        }
    }

    const content = cmContent();
    if (!content) {
        throw writeBlockedError('comment on this PR / Issue (comment box not rendered)');
    }
    if (!visible(content)) {
        throw writeBlockedError('comment on this PR / Issue (comment editor is hidden)');
    }

    // 2. 写入正文：paste 事件 → execCommand insertText → 改 DOM 并派发 input
    content.focus();
    await sleep(150);
    if (cmText()) {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(content);
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('delete');
        await sleep(150);
    }
    const filled = () => norm(cmText()).includes(norm(text).slice(0, 12));

    try {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        content.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch (err) { /* DataTransfer 不可用时走后续兜底 */ }
    await sleep(300);
    if (!filled()) {
        content.focus();
        document.execCommand('insertText', false, text);
        await sleep(300);
    }
    if (!filled()) {
        content.focus();
        content.textContent = text;
        content.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
        await sleep(300);
    }
    if (!cmText()) throw new Error('failed to fill the comment editor');

    // 3. 点击「发送评论」：必须在编辑器同一容器内按文本找按钮，避免误点「取消」
    const findSubmit = () => {
        for (const root of [editorShell(), document.querySelector('.comment-editor')]) {
            if (!root) continue;
            const hit = [...root.querySelectorAll('button')].find(
                (b) => (b.textContent || '').replace(/\\s/g, '') === '发送评论' && !b.disabled
            );
            if (hit) return hit;
        }
        return null;
    };
    let submit = null;
    for (let i = 0; i < 10 && !submit; i++) {
        submit = findSubmit();
        if (!submit) await sleep(300);
    }
    if (!submit) {
        throw writeBlockedError('comment on this PR / Issue (submit button is disabled)');
    }
    pointerClick(submit);
    await sleep(2000);

    // 4. 校验：编辑器被清空，或评论首行已出现在讨论区
    const cleared = !cmText();
    const appeared = (document.body.innerText || '').includes(normalize(text).split('\\n')[0].slice(0, 20));
    if (!cleared && !appeared && document.querySelector('.yidun, [class*="yidun"]')) {
        throw new Error('a verification code appeared: solve it manually in the browser page, then retry');
    }
    return { posted: cleared || appeared, editorCleared: cleared, appearedInDiscussion: appeared, content: text };
}`;

/**
 * Label 相关动作共用的页面侧辅助逻辑。
 *
 * 每次动作都是独立的一次 eval，变量无法跨调用复用，因此这里以字符串常量
 * 的形式拼进各个 functionStr。
 */
const LABEL_HELPERS_SNIPPET = `${PAGE_STATE_SNIPPET}

${POINTER_CLICK_SNIPPET}

// Issue 页（.aside-label-set）与 PR 页（.set-skeleton）的侧栏容器不同，
// 但入口按钮都带 aria-label="Label"。
//
// 这里只在这两个已知容器内查找，不再做全局兜底：全局选择器会把无权限页面上
// 其他同名控件误当成入口，导致弹窗打不开却报出「page shape changed」这类
// 与实际原因无关的错误。
const labelEntry = () => {
    for (const scope of ['.aside-label-set', '.set-skeleton']) {
        for (const root of document.querySelectorAll(scope)) {
            if (!norm(root.innerText).startsWith('Label')) continue;
            const btn = root.querySelector('[aria-label="Label"], .aside-set-gear, .aside-set-btn');
            if (btn && visible(btn)) return btn;
        }
    }
    return null;
};

const labelPopover = () => [...document.querySelectorAll('[role="dialog"]')]
    .find((el) => visible(el) && (el.innerText || '').includes('Label')) || null;

const openLabelPopover = async () => {
    const existing = labelPopover();
    if (existing) return existing;
    const entry = labelEntry();
    if (!entry) {
        // Issue 页容器会显式标出只读（无权限时 aria-readonly="true"），
        // 这比笼统的「找不到入口」更能说明问题
        const readonly = [...document.querySelectorAll('.aside-label-set')].some(
            (el) => el.getAttribute('aria-readonly') === 'true'
        );
        if (readonly) {
            throw new Error('label panel is read-only on ' + location.hostname + ': the account cannot edit labels here');
        }
        throw writeBlockedError('edit labels (label entry is not rendered)');
    }
    pointerClick(entry);
    if (typeof entry.focus === 'function') {
        try { entry.focus(); } catch (err) { /* 非可聚焦元素，忽略 */ }
    }
    for (let i = 0; i < 12; i++) {
        await sleep(250);
        const pop = labelPopover();
        if (pop) return pop;
    }
    throw new Error('label panel did not open: the page may still be loading, retry later');
};

// 选中态只看 svg 的 visibility：未选中 visibility:hidden，选中后改成 visible。
// 注意 opacity 恒为 1，不能拿它当判断依据（实测踩过，会把所有选项都判成已选中）。
const optionChecked = (option) => {
    const svg = option.querySelector('svg');
    if (!svg) return false;
    const inline = svg.getAttribute('style') || '';
    if (/visibility\\s*:\\s*hidden/i.test(inline)) return false;
    if (/visibility\\s*:\\s*visible/i.test(inline)) return true;
    return getComputedStyle(svg).visibility === 'visible';
};

// 弹窗里除了真实 label，还会混入「创建新 label：xxx」「使用当前文本搜索」等操作项，
// 只有带 .custom-filter-option-name 的才是可勾选的 label
const readOptions = (pop) => [...pop.querySelectorAll('.custom-option')]
    .map((option) => {
        const nameEl = option.querySelector('.custom-filter-option-name');
        if (!nameEl) return null;
        const name = norm(nameEl.getAttribute('title') || nameEl.textContent);
        return name ? { name, option, checked: optionChecked(option) } : null;
    })
    .filter(Boolean);

// 弹窗关闭才发出 PUT 写请求，必须等到侧栏刷新后再判断结果
const closeLabelPopover = async (pop) => {
    const closeBtn = (pop && pop.querySelector('.close-btn')) || null;
    if (closeBtn) {
        pointerClick(closeBtn);
    } else {
        document.body.click();
    }
    await sleep(1800);
};

const asideLabelText = () => {
    const aside = document.querySelector('.aside-label-content');
    if (aside) return norm(aside.innerText);
    const skeleton = [...document.querySelectorAll('.set-skeleton')].find((el) => norm(el.innerText).startsWith('Label'));
    if (!skeleton) return '';
    return norm(skeleton.innerText).replace(/^Label\\s*/, '');
};`;

const GITCODE_LIST_LABELS_FN = `async () => {
    ${LABEL_HELPERS_SNIPPET}

    const pop = await openLabelPopover();
    const options = readOptions(pop);
    const result = {
        total: options.length,
        labels: options.map((item) => item.name),
        selected: options.filter((item) => item.checked).map((item) => item.name),
        appliedOnPage: asideLabelText()
    };
    await closeLabelPopover(pop);
    return result;
}`;

/**
 * AddLabel / RemoveLabel 共用的实现：按 names 增删，未涉及的 label 保持原状。
 *
 * 页面只有「勾选/取消勾选」两种操作，没有直接赋值入口，因此这里按目标状态
 * 逐个点击，最后统一关闭弹窗触发写请求。
 */
function buildToggleLabelFn(mode) {
    const wantChecked = mode === 'add';
    return `async (args) => {
    ${LABEL_HELPERS_SNIPPET}

    const raw = args && args.names;
    const names = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [])
        .map((item) => norm(item))
        .filter(Boolean);
    if (names.length === 0) throw new Error('names is required: label name(s), comma separated');

    const pop = await openLabelPopover();
    const options = readOptions(pop);
    if (options.length === 0) {
        await closeLabelPopover(pop);
        throw new Error('no labels available in this repository: create one at /<owner>/<repo>/labels first');
    }

    const byName = new Map(options.map((item) => [item.name, item]));
    const missing = names.filter((name) => !byName.has(name));
    if (missing.length > 0) {
        await closeLabelPopover(pop);
        throw new Error(
            'label not found: ' + missing.join(', ') + ' (available: ' + options.map((item) => item.name).join(', ') + ')'
        );
    }

    const changed = [];
    const skipped = [];
    for (const name of names) {
        const item = byName.get(name);
        if (item.checked === ${wantChecked}) {
            skipped.push(name);
            continue;
        }
        pointerClick(item.option);
        await sleep(400);
        changed.push(name);
    }

    // 点击只改本地状态，必须关闭弹窗才会落库
    await closeLabelPopover(pop);
    const applied = asideLabelText();
    return {
        changed,
        skipped,
        appliedOnPage: applied,
        note: changed.length > 0 ? 'changes are saved when the label panel closes' : 'already in the requested state'
    };
}`;
}

const GITCODE_ADD_LABEL_FN = buildToggleLabelFn('add');
const GITCODE_REMOVE_LABEL_FN = buildToggleLabelFn('remove');

/**
 * 删除评论：从每条讨论的「更多」菜单里点「删除评论」。
 *
 * 页面结构（实测）：
 * - `.comment-more-action`（更多）在所有讨论条目上都存在，菜单内容却不同：
 *   自己的评论有「删除评论」，别人的只有「复制链接 / 复制Markdown / 引用回复」。
 *   因此能否删除必须看菜单里有没有这一项，不能看按钮是否存在。
 * - 事件流条目（.g-discussion-header-only-event-msg）没有正文也没有该按钮。
 * - 菜单是 reka-dropdown（[role="menu"].issue-comment-more-menu），
 *   条目为 `.gc-ui-dropdown-item`。
 * - 点击后弹出确认框，正文「确认删除此评论？」，按钮「取消 / 确认」。
 *
 * 定位评论按正文片段匹配：评论正文渲染在 `.md-render` 里；
 * 校验删除结果用条目的 `tid-<id>`，避免同一句话出现在别处时误判。
 */
const GITCODE_REMOVE_COMMENT_FN = `async (args) => {
    ${PAGE_STATE_SNIPPET}

    ${POINTER_CLICK_SNIPPET}

    const raw = args && args.content;
    const needle = norm(typeof raw === 'string' ? raw : '');
    if (!needle) throw new Error('content is required: a unique snippet of the comment to remove');

    // 先只在「有正文」的讨论条目里找，把「找不到评论」和「不是自己的评论」
    // 分开：前者是参数错，后者是权限问题，两者的处理方式完全不同
    const withBody = [...document.querySelectorAll('.comment-box')].filter((box) => box.querySelector('.md-render'));
    const matched = withBody.filter((box) => norm(box.innerText || '').includes(needle));
    if (matched.length === 0) {
        throw new Error('no comment on this page matches "' + needle + '": the text must match a comment on this page');
    }
    if (matched.length > 1) {
        throw new Error('the snippet "' + needle + '" matches ' + matched.length + ' comments: pass a longer unique snippet');
    }

    const box = matched[0];
    const more = box.querySelector('.comment-more-action');
    if (!more) throw writeBlockedError('open the comment menu (actions are not rendered, the page may still be loading)');

    pointerClick(more);

    let item = null;
    for (let i = 0; i < 10 && !item; i++) {
        await sleep(200);
        item = [...document.querySelectorAll('.gc-ui-dropdown-item')].find(
            (el) => norm(el.innerText || '') === '删除评论' && visible(el)
        );
    }
    if (!item) {
        // 关掉菜单，避免残留下拉挡住后续操作
        document.body.click();
        if (!isLoggedIn()) {
            throw new Error(
                'not logged in on ' + location.hostname + ': gitcode.com and atomgit.com keep separate login sessions, finish logging in on ' + location.hostname + ' and retry'
            );
        }
        throw new Error(
            'cannot delete this comment on ' + location.hostname + ': it was not posted by the logged-in account, only your own comments have a delete entry'
        );
    }

    pointerClick(item);

    let dialog = null;
    for (let i = 0; i < 10 && !dialog; i++) {
        await sleep(200);
        dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find(
            (el) => visible(el) && norm(el.innerText || '').includes('确认删除此评论')
        );
    }
    if (!dialog) throw new Error('delete confirmation did not appear: retry, or delete it manually in the page');

    const confirm = [...dialog.querySelectorAll('button')].find((b) => norm(b.innerText || '') === '确认');
    if (!confirm) throw new Error('confirmation button not found: the dialog shape may have changed');
    pointerClick(confirm);
    await sleep(2000);

    // 讨论条目带 tid-<id>，删除后该节点会从 DOM 移除；
    // 用节点而不是正文文本做校验，避免同一句话出现在别处时误判为未删除
    const boxId = box.id || '';
    const stillThere = () => {
        if (boxId) return !!document.getElementById(boxId);
        return [...document.querySelectorAll('.comment-box')].some((el) => norm(el.innerText || '').includes(needle));
    };
    for (let i = 0; i < 10 && stillThere(); i++) await sleep(300);

    return { removed: !stillThere(), content: needle };
}`;

/**
 * 关闭 PR / Issue。
 *
 * 两处入口形态不同（实测）：
 * - PR：#discuss 页的 `.merge-buttons` 里是「关闭」按钮，点击后弹出
 *   「关闭 PullRequest」确认框，需再点「确认」。
 * - Issue：关闭按钮是 `.comment-editor__actions` 里的「完成并关闭 Issue」，
 *   而评论编辑器默认折叠（`.add-discussion-editor` 带 hidden、高度为 0），
 *   因此必须先展开评论框才能拿到按钮。点击后直接生效，没有二次确认。
 *
 * 两者关闭后都只剩「重新打开」入口，作为结果校验的共同信号。
 */
function buildCloseFn(kind) {
    const isPull = kind === 'pull';
    const labels = isPull ? "['关闭', 'Close']" : "['完成并关闭 Issue', '关闭 Issue', 'Close issue']";
    const scope = isPull ? '.merge-buttons' : '.comment-editor__actions';
    const what = isPull ? 'close this pull request' : 'close this issue';
    // Issue 的关闭按钮在评论编辑器内，折叠时不可见，需要先展开
    const expandEditor = isPull
        ? ''
        : `
    // Issue 的关闭按钮在评论编辑器操作行里，编辑器折叠时高度为 0。
    // 依次尝试折叠态入口与直接去掉 hidden，与 AddComment 的展开策略保持一致。
    if (![...document.querySelectorAll('${scope} button')].some((b) => visible(b))) {
        const collapsed = [
            document.querySelector('.add-discussion-collapsed-input'),
            document.querySelector('.add-discussion-collapsed'),
            document.querySelector('.add-discussion-layout')
        ].filter(Boolean);
        for (const el of collapsed) {
            pointerClick(el);
            if (typeof el.focus === 'function') {
                try { el.focus(); } catch (err) { /* 非可聚焦元素，忽略 */ }
            }
            await sleep(350);
            if ([...document.querySelectorAll('${scope} button')].some((b) => visible(b))) break;
        }
    }
    if (![...document.querySelectorAll('${scope} button')].some((b) => visible(b))) {
        const shell = document.querySelector('.add-discussion-editor');
        if (shell && shell.classList.contains('hidden')) {
            shell.classList.remove('hidden');
            await sleep(300);
        }
    }
`;
    return `async () => {
    ${PAGE_STATE_SNIPPET}

    ${POINTER_CLICK_SNIPPET}

    if (isClosed()) {
        return { closed: true, alreadyClosed: true, status: statusChip() };
    }
${expandEditor}
    const wanted = ${labels};
    const closeBtn = [...document.querySelectorAll('${scope} button')].find((b) => {
        const text = norm(b.innerText || '');
        return wanted.includes(text) && visible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
    });
    if (!closeBtn) {
        throw writeBlockedError('${what} (close button is not rendered or is disabled)');
    }

    pointerClick(closeBtn);
    await sleep(600);

    // PR 会二次确认，Issue 直接生效；有弹窗就点确认，没弹窗就继续等状态变化
    const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find(
        (el) => visible(el) && /关闭/.test(norm(el.innerText || ''))
    );
    let confirmed = false;
    if (dialog) {
        const confirm = [...dialog.querySelectorAll('button')].find((b) => /^(确认|确定|Confirm|OK)$/.test(norm(b.innerText || '')));
        if (!confirm) throw new Error('confirmation button not found: the dialog shape may have changed');
        pointerClick(confirm);
        confirmed = true;
    }

    for (let i = 0; i < 20; i++) {
        await sleep(300);
        if (isClosed()) return { closed: true, alreadyClosed: false, confirmed, status: statusChip() };
    }
    throw new Error(
        'close request was not reflected on the page: ' + (confirmed ? 'the site may have rejected it, check the page for an error prompt' : 'no confirmation dialog appeared and the status did not change')
    );
}`;
}

const GITCODE_CLOSE_PULL_FN = buildCloseFn('pull');
const GITCODE_CLOSE_ISSUE_FN = buildCloseFn('issue');

const GITCODE_ADD_COMMENT = {
    kind: 'action',
    name: 'AddComment',
    description:
        '在当前 PR / Issue 的讨论区发表一条评论（自动展开评论框、填入内容并点击发送）。' +
        'posted=true 表示站点已受理发送请求；评论可能进入审核队列，展示有延迟',
    args: {
        content: '要发表的评论文字，支持 Markdown 多行文本'
    },
    functionStr: GITCODE_ADD_COMMENT_FN
};

const GITCODE_LIST_LABELS = {
    kind: 'action',
    name: 'ListLabels',
    description: '列出当前 PR / Issue 所在仓库的全部 Label，并标出本条目已选中的那些',
    functionStr: GITCODE_LIST_LABELS_FN
};

const GITCODE_ADD_LABEL = {
    kind: 'action',
    name: 'AddLabel',
    description:
        '给当前 PR / Issue 添加一个或多个 Label。已完成选中的会自动跳过，其他 Label 保持原状。' +
        'Label 必须在仓库中已存在（可用 ListLabels 查看）',
    args: {
        names: '要添加的 Label 名称，多个用英文逗号分隔，如：bug,help wanted'
    },
    functionStr: GITCODE_ADD_LABEL_FN
};

const GITCODE_REMOVE_LABEL = {
    kind: 'action',
    name: 'RemoveLabel',
    description: '移除当前 PR / Issue 上的一个或多个 Label。本来就未选中的会自动跳过，其他 Label 保持原状',
    args: {
        names: '要移除的 Label 名称，多个用英文逗号分隔'
    },
    functionStr: GITCODE_REMOVE_LABEL_FN
};

const GITCODE_REMOVE_COMMENT = {
    kind: 'action',
    name: 'RemoveComment',
    description:
        '删除当前 PR / Issue 讨论区里自己发表的一条评论（按正文片段唯一定位，走「更多 → 删除评论 → 确认」）。' +
        '只能删除自己的评论；别人的评论没有删除入口，会直接报错',
    args: {
        content: '用于定位评论的正文片段，需在该页面唯一匹配某一条评论'
    },
    functionStr: GITCODE_REMOVE_COMMENT_FN
};

const GITCODE_CLOSE_PULL = {
    kind: 'action',
    name: 'ClosePullRequest',
    description:
        '关闭当前 Pull Request（自动点击「关闭」并在确认框中确认）。已关闭时直接返回 alreadyClosed=true，不会重复操作',
    functionStr: GITCODE_CLOSE_PULL_FN
};

const GITCODE_CLOSE_ISSUE = {
    kind: 'action',
    name: 'CloseIssue',
    description: '关闭当前 Issue（点击「完成并关闭 Issue」）。已关闭时直接返回 alreadyClosed=true，不会重复操作',
    functionStr: GITCODE_CLOSE_ISSUE_FN
};

/**
 * 两个域名共用同一实现：atomgit.com 是 gitcode.com 的别名站点。
 *
 * PR 侧 pattern 只锚定到 `<owner>/<repo>/pull/<number>` 及其子路由，再由生成器
 * 按路径过滤：PR 详情页与 `/discuss` 讨论页有讨论区评论区，而 `/diffs`、
 * `/commit`、`/check` 使用行内 review 评论体系、没有讨论区评论框。
 * Label 侧栏与关闭入口在这些页面都存在，但为避免模型在无评论区页面误用
 * AddComment / RemoveComment，统一按同一套页面白名单控制。
 */
const SUPPORTED_PULL_SUBPATHS = ['discuss'];

function parsePath(url) {
    try {
        return new URL(url).pathname.split('/').filter(Boolean);
    } catch {
        return [];
    }
}

function isPullDiscussionPage(url) {
    const segments = parsePath(url);
    const pullIndex = segments.indexOf('pull');
    // 期望形态：<owner>/<repo>/pull/<number>[/discuss]
    if (pullIndex !== 2 || segments.length < 4) return false;
    if (segments.length === 4) return true;
    return segments.length === 5 && SUPPORTED_PULL_SUBPATHS.includes(segments[4]);
}

function isIssueDetailPage(url) {
    const segments = parsePath(url);
    const issueIndex = segments.indexOf('issues');
    // 期望形态：<owner>/<repo>/issues/<number>
    return issueIndex === 2 && segments.length === 4 && /^\d+$/.test(segments[3]);
}

export function registerGitcodeHints(ctx) {
    const pullDiscussionGenerator = (context) =>
        isPullDiscussionPage(context.url) ? [GITCODE_ADD_COMMENT, GITCODE_REMOVE_COMMENT] : [];
    const pullLabelGenerator = (context) =>
        isPullDiscussionPage(context.url) ? [GITCODE_LIST_LABELS, GITCODE_ADD_LABEL, GITCODE_REMOVE_LABEL] : [];
    const pullCloseGenerator = (context) => (isPullDiscussionPage(context.url) ? [GITCODE_CLOSE_PULL] : []);
    const issueGenerator = (context) =>
        isIssueDetailPage(context.url)
            ? [
                  GITCODE_ADD_COMMENT,
                  GITCODE_REMOVE_COMMENT,
                  GITCODE_LIST_LABELS,
                  GITCODE_ADD_LABEL,
                  GITCODE_REMOVE_LABEL,
                  GITCODE_CLOSE_ISSUE
              ]
            : [];

    for (const host of ['gitcode.com', 'atomgit.com']) {
        ctx.browser.hint.register(`${host}/*/*/pull/**`, pullDiscussionGenerator);
        ctx.browser.hint.register(`${host}/*/*/pull/**`, pullLabelGenerator);
        ctx.browser.hint.register(`${host}/*/*/pull/**`, pullCloseGenerator);
        ctx.browser.hint.register(`${host}/*/*/issues/**`, issueGenerator);
    }
}
