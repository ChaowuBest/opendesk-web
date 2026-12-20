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

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'opendesk-sidebar-collapsed';

/** 与 splitter.js 中 #leftPanel 的 width 过渡（0.22s）保持一致，留出少量余量。 */
const SIDEBAR_WIDTH_TRANSITION_MS = 240;

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

type CollapsibleSplitter = HTMLElement & {
    setCollapsed?: (collapsed: boolean) => void;
};

type SidebarLayoutController = {
    setCollapsed: (collapsed: boolean) => void;
    destroy: () => void;
};

type RightPanelFreezer = {
    start: () => void;
    end: () => void;
};

function prefersReducedMotion(root: Document): boolean {
    return root.defaultView?.matchMedia?.(REDUCED_MOTION_QUERY).matches === true;
}

/**
 * 侧边栏宽度过渡期间冻结右侧面板内容的宽度。
 *
 * splitter 的展开/收起是一段 0.22s 的 width 过渡，右侧内容（任务对话、应用视图）
 * 会随可视宽度逐帧重新布局。对话越长节点越多，单帧 layout 越贵——实测数千节点的
 * 长对话下单帧可达数百毫秒，整段动画会退化成一两次巨大的卡顿。
 *
 * 冻结后过渡只改变容器的裁切区域，内容不再逐帧重排，动画结束后统一恢复
 * `width: 100%` 并重排一次。
 */
function createRightPanelFreezer(root: Document): RightPanelFreezer {
    let restoreTimer: ReturnType<typeof setTimeout> | null = null;
    let frozenPanel: HTMLElement | null = null;
    let frozenInner: HTMLElement | null = null;
    let originalWidth: string | null = null;

    const end = (): void => {
        if (restoreTimer !== null) {
            clearTimeout(restoreTimer);
            restoreTimer = null;
        }
        if (!frozenInner) {
            return;
        }
        frozenInner.style.width = originalWidth ?? '';
        if (frozenPanel) {
            frozenPanel.style.overflowX = '';
        }
        frozenPanel = null;
        frozenInner = null;
        originalWidth = null;
    };

    const start = (): void => {
        if (!frozenInner) {
            const panel = root.getElementById('rightPanel');
            const inner = root.getElementById('rightPanelInner');
            if (!panel || !inner) {
                return;
            }
            // 必须用精确的浮点宽度：写成取整的 px 会与 100% 的亚像素宽度产生差异，
            // 赋值瞬间就会触发一次整棵子树的重排，冻结反而变成额外开销。
            const width = inner.getBoundingClientRect().width;
            if (!(width > 0)) {
                return;
            }
            frozenPanel = panel;
            frozenInner = inner;
            originalWidth = inner.style.width;
            // 展开方向内容比容器宽，避免过渡期间冒出横向滚动条
            panel.style.overflowX = 'hidden';
            inner.style.width = `${width}px`;
        }
        // 连点切换时保持首次冻结的基准宽度，只延长释放时间
        if (restoreTimer !== null) {
            clearTimeout(restoreTimer);
        }
        restoreTimer = setTimeout(end, SIDEBAR_WIDTH_TRANSITION_MS);
    };

    return { start, end };
}

function readStoredCollapsedState(): boolean {
    try {
        return localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true';
    } catch {
        return false;
    }
}

/**
 * 读取侧边栏当前的收起状态。
 *
 * 收起时视觉状态（`sidebar-collapsed` class 与 `data-collapsed`）要等宽度过渡结束才切换，
 * 过渡期间只能以 splitter 的 `collapsed` 属性为准——它随收起请求同步更新。
 * 用 class 反推会把过渡中的收起读成"未收起"。
 */
export function isSidebarCollapsed(root: Document = document): boolean {
    const splitter = root.querySelector('splitter-widget');
    if (splitter) {
        return splitter.hasAttribute('collapsed');
    }
    return root.getElementById('app-root')?.classList.contains('sidebar-collapsed') ?? false;
}

function storeCollapsedState(collapsed: boolean): void {
    try {
        localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(collapsed));
    } catch {
        // localStorage can be unavailable in restricted renderer contexts.
    }
}

export function initializeSidebarLayout(root: Document = document): SidebarLayoutController | null {
    const appRoot = root.getElementById('app-root');
    const splitter = root.querySelector('splitter-widget') as CollapsibleSplitter | null;
    const sidebar = root.getElementById('main-sidebar');
    const expandButton = root.getElementById('expand-sidebar-btn');

    if (!appRoot || !splitter || !sidebar) {
        return null;
    }

    const freezer = createRightPanelFreezer(root);
    const leftPanel = root.getElementById('leftPanel');

    /**
     * 逻辑上的收起状态。
     *
     * 收起时视觉状态（`data-collapsed` 与 `#leftPanel` 的 padding）要等到宽度过渡结束才切换，
     * 所以不能用 class 反推当前状态——否则过渡中的第二次点击会被判成"没有变化"。
     */
    let collapsedState = readStoredCollapsedState();
    let frozenWrapper: { element: HTMLElement; width: string } | null = null;
    let frozenSidebarOverflow: string | null = null;
    let frozenLeftPanelOverflow: string | null = null;
    let pendingVisualState: boolean | null = null;
    let visualTimer: ReturnType<typeof setTimeout> | null = null;
    /** 上一次收起前测得的侧栏内容宽度，用于展开时把内容直接按目标宽度排版。 */
    let expandedContentWidth = 0;

    const applyVisualState = (collapsed: boolean): void => {
        appRoot.classList.toggle('sidebar-collapsed', collapsed);
        if (collapsed) {
            sidebar.setAttribute('data-collapsed', '');
        } else {
            sidebar.removeAttribute('data-collapsed');
        }
    };

    /**
     * 展开后的侧栏内容宽度（`#leftPanel` 内容盒宽度）。
     *
     * 以 splitter 记录的分栏宽度为准：收起期间窗口尺寸变化时，缓存下来的实测宽度会过期。
     * splitter 还没渲染出分栏宽度时退回上次收起前实测的内容宽度。
     */
    const resolveExpandedContentWidth = (): number => {
        const slot = splitter.shadowRoot?.getElementById('leftPanel');
        const slotWidth = slot ? Number.parseFloat(slot.style.width) : Number.NaN;
        if (!Number.isFinite(slotWidth) || slotWidth <= 0) {
            return expandedContentWidth;
        }
        const view = root.defaultView;
        let padding = 0;
        if (leftPanel && typeof view?.getComputedStyle === 'function') {
            const style = view.getComputedStyle(leftPanel);
            const left = Number.parseFloat(style.paddingLeft);
            const right = Number.parseFloat(style.paddingRight);
            if (Number.isFinite(left) && Number.isFinite(right)) {
                padding = left + right;
            }
        }
        return Math.max(0, slotWidth - padding);
    };

    /**
     * 冻结侧栏内容的排版宽度。
     *
     * 宽度过渡期间容器逐帧变宽/变窄，如果内容跟着挤压，展开时会被压成一列窄高条
     * （50px 容器里塞完整侧边栏），收起时又会在 316px 容器里闪出窄条。
     * 固定内容宽度后过渡只改变容器的裁切区域，内容保持可读排版。
     */
    const freezeContent = (width: number): void => {
        const wrapper = sidebar.querySelector<HTMLElement>('.sb-full-wrapper');
        if (!wrapper || !(width > 0)) {
            return;
        }
        if (!frozenWrapper) {
            frozenWrapper = { element: wrapper, width: wrapper.style.width };
            // 内容宽于容器时裁掉溢出，避免出现横向滚动条把内容顶高
            if (frozenSidebarOverflow === null) {
                frozenSidebarOverflow = sidebar.style.overflow;
            }
            sidebar.style.overflow = 'hidden';
            if (leftPanel && frozenLeftPanelOverflow === null) {
                frozenLeftPanelOverflow = leftPanel.style.overflow;
                leftPanel.style.overflow = 'hidden';
            }
        }
        wrapper.style.width = `${width}px`;
    };

    const releaseContentFreeze = (): void => {
        if (visualTimer !== null) {
            clearTimeout(visualTimer);
            visualTimer = null;
        }
        if (frozenWrapper) {
            frozenWrapper.element.style.width = frozenWrapper.width;
            frozenWrapper = null;
        }
        if (frozenSidebarOverflow !== null) {
            sidebar.style.overflow = frozenSidebarOverflow;
            frozenSidebarOverflow = null;
        }
        if (leftPanel && frozenLeftPanelOverflow !== null) {
            leftPanel.style.overflow = frozenLeftPanelOverflow;
            frozenLeftPanelOverflow = null;
        }
    };

    const scheduleSettle = (collapsed: boolean): void => {
        if (visualTimer !== null) {
            clearTimeout(visualTimer);
        }
        pendingVisualState = collapsed;
        visualTimer = setTimeout(() => {
            visualTimer = null;
            if (pendingVisualState !== null) {
                applyVisualState(pendingVisualState);
                pendingVisualState = null;
            }
            releaseContentFreeze();
        }, SIDEBAR_WIDTH_TRANSITION_MS);
    };

    const applyCollapsedState = (collapsed: boolean, persist = true, animate = true): void => {
        const stateChanged = collapsedState !== collapsed;
        collapsedState = collapsed;
        // 反向切换（过渡中连点）：丢弃还没落定的视觉状态，别让内容先切成窄条再切回来
        const pendingTarget = pendingVisualState;
        if (pendingTarget !== null && pendingTarget !== collapsed) {
            pendingVisualState = null;
        }
        // 过渡中收到同向的重复请求（聚焦布局激活会再派发一次 collapsed:true）：
        // 保持正在进行的动画与内容冻结，只同步状态，别让窄条在宽容器里提前冒出来
        const sameTargetPending = animate && pendingTarget === collapsed;
        const animateNow = animate && stateChanged && !prefersReducedMotion(root);
        if (sameTargetPending) {
            // 动画与收尾定时器都已在跑，不需要重新调度
        } else if (!animateNow) {
            releaseContentFreeze();
            applyVisualState(collapsed);
        } else {
            freezer.start();
            if (collapsed) {
                const wrapper = sidebar.querySelector<HTMLElement>('.sb-full-wrapper');
                const width = wrapper ? wrapper.getBoundingClientRect().width : 0;
                if (width > 0) {
                    expandedContentWidth = width;
                }
                // 收起：先按当前内容宽度固定，容器收窄时只裁切，落定后再切窄条
                freezeContent(width);
            } else {
                // 展开：先切回完整侧边栏，并按目标宽度排版，避免被 50px 容器挤成窄高条
                applyVisualState(false);
                freezeContent(resolveExpandedContentWidth());
            }
            scheduleSettle(collapsed);
        }
        // 属性必须同步刷新：视觉状态被推迟到过渡结束，它就是这段时间里唯一可靠的状态来源
        splitter.toggleAttribute('collapsed', collapsed);
        if (typeof splitter.setCollapsed === 'function') {
            splitter.setCollapsed(collapsed);
        }
        if (expandButton) {
            expandButton.hidden = !collapsed;
            expandButton.setAttribute('aria-expanded', String(!collapsed));
        }
        if (persist) {
            storeCollapsedState(collapsed);
        }
        root.dispatchEvent(
            new CustomEvent('sidebar-visibility-changed', {
                detail: { collapsed }
            })
        );
    };

    // 中心的临时断点不改变用户在普通对话中选择的分栏状态。
    const menu = root.getElementById('automation-menu');
    const backdrop = root.getElementById('automation-backdrop');
    let centerActive = false;
    let mode: 'desktop' | 'rail' | 'drawer' = 'desktop';
    const setDrawerOpen = (open: boolean): void => {
        splitter.toggleAttribute('drawer-open', open);
        menu?.setAttribute('aria-expanded', String(open));
        if (open) sidebar.querySelector<HTMLElement>('#open-automation-btn')?.focus();
    };
    const toggleDrawer = (): void => setDrawerOpen(!splitter.hasAttribute('drawer-open'));
    const closeDrawer = (): void => {
        if (!splitter.hasAttribute('drawer-open')) return;
        setDrawerOpen(false);
        menu?.focus();
    };
    const onEscape = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') closeDrawer();
    };
    const resize = (): void => {
        const width = root.defaultView?.innerWidth ?? Infinity;
        const next = !centerActive || width >= 940 ? 'desktop' : width < 760 ? 'drawer' : 'rail';
        if (next === mode) return;
        mode = next;
        freezer.end();
        pendingVisualState = null;
        setDrawerOpen(false);
        splitter.toggleAttribute('automation-drawer', mode === 'drawer');
        applyCollapsedState(mode === 'desktop' ? readStoredCollapsedState() : mode === 'rail', false, false);
    };
    const onViewChanged = (event: Event): void => {
        centerActive = (event as CustomEvent).detail?.appBundle === 'todomgr';
        setDrawerOpen(false);
        resize();
    };
    root.defaultView?.addEventListener('od-view-changed', onViewChanged);
    root.defaultView?.addEventListener('resize', resize);
    menu?.addEventListener('click', toggleDrawer);
    backdrop?.addEventListener('click', closeDrawer);
    root.addEventListener('keydown', onEscape);

    const collapseRequestHandler = (event: Event): void => {
        const detail = (event as CustomEvent<{ collapsed?: boolean; persist?: boolean }>).detail;
        if (mode === 'drawer') return setDrawerOpen(detail?.collapsed === false);
        applyCollapsedState(detail?.collapsed ?? true, mode === 'desktop' && (detail?.persist ?? true));
    };
    const expandClickHandler = (): void => applyCollapsedState(false, mode === 'desktop');

    root.addEventListener('sidebar-collapse-request', collapseRequestHandler);
    if (expandButton) {
        expandButton.addEventListener('click', expandClickHandler);
    }

    // 启动时直接落到存储的收起状态，没有过渡动画，不需要冻结
    applyCollapsedState(collapsedState, false, false);

    return {
        setCollapsed: applyCollapsedState,
        destroy: () => {
            root.defaultView?.removeEventListener('od-view-changed', onViewChanged);
            root.defaultView?.removeEventListener('resize', resize);
            menu?.removeEventListener('click', toggleDrawer);
            backdrop?.removeEventListener('click', closeDrawer);
            root.removeEventListener('keydown', onEscape);
            root.removeEventListener('sidebar-collapse-request', collapseRequestHandler);
            if (expandButton) {
                expandButton.removeEventListener('click', expandClickHandler);
            }
            releaseContentFreeze();
            freezer.end();
        }
    };
}
