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

export const CENTER_CSS = `
/* 创建流程的变量作用域跟着「当前面板」走：选择界面（home 面板）与模板列表各自
   成域，这样滑轨里并存的两块内容不会把 --paper/--accent 之类的变量泄漏给表单。 */
@scope (.tm-center, .tm-slide-pane-home, .tm-detail-scroll:has(.tm-templates)) {
    :scope {
        --paper: light-dark(#fff, #252526);
        --ink: light-dark(#1c1917, #efedea);
        --text: light-dark(#1f2937, #e4e4e4);
        --soft: light-dark(#4a4642, #d5d1cb);
        --muted: light-dark(#687181, #b1b1b3);
        --line: light-dark(rgba(0, 0, 0, 0.085), rgba(255, 255, 255, 0.12));
        --edge: light-dark(rgba(0, 0, 0, 0.15), rgba(255, 255, 255, 0.2));
        --hover: light-dark(#f6f4f2, #343231);
        --red: light-dark(#df4436, #ff7866);
        --danger: light-dark(#c83229, #ff9182);
        --rose: light-dark(#fdeeec, #442e29);
        --blue: light-dark(#4267b2, #94baff);
        --green: light-dark(#09845a, #62d5a2);
        --accent: light-dark(#cc3625, #ff8c7b);
        --accent-tint: light-dark(#feeeeb, #472e29);
        --accent-border: light-dark(#f6cdc6, #77463c);
        --quiet: light-dark(#716b66, #bcb6b1);
        --linen: light-dark(#fbfaf9, #292828);
        --rule: light-dark(#e9e6e3, #444140);
        --hairline: light-dark(#f0edea, #393735);
        --state-green: light-dark(#1f9d66, #62d5a2);
        color-scheme: light;
        color: var(--soft);
        background: var(--paper);
        line-height: 1.55;
        overflow-wrap: anywhere;
        -webkit-font-smoothing: antialiased;
    }
    :scope:is([data-theme='dark'] *) {
        color-scheme: dark;
    }
}
.tm-detail-scroll:has(.tm-templates) {
    display: flex;
    flex-direction: column;
    height: 494px;
}
@scope (.tm-center) to (task-view) {
    .center {
        --margin: 24px;
        --inset: clamp(20px, 3cqw, 34px);
        --glyph: calc(var(--fs-base) * 15 / 13);
        --glyph-lg: calc(var(--fs-base) * 17 / 13);
    }
    @container (max-width: 910px) {
        .center {
            --margin: 17px;
            --inset: 18px;
        }
    }
    @container (max-width: 690px) {
        .center {
            --margin: 16px;
            --inset: var(--margin);
        }
    }
    @container (max-width: 500px) {
        .center {
            --margin: 14px;
        }
    }
    @layer components {
        button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-width: 0;
            max-width: 100%;
            gap: 6px;
            line-height: 1.45;
            font-weight: 500;
            border: 1px solid transparent;
            border-radius: 7px;
            padding: 5px 8px;
            transition: background 0.13s, border-color 0.15s;
        }
        .task-actions > button,
        .sectionbar .detail-action,
        .histactions button {
            white-space: nowrap;
            font-size: var(--fs-md);
            font-weight: 400;
            gap: 5px;
            padding: 2px 8px;
            min-height: 28px;
        }
        .filters input[type='date'] {
            padding: 5px 10px;
            background: var(--paper);
            border: 1px solid var(--rule);
            border-radius: 7px;
            line-height: 1.5;
        }
        /* 筛选下拉：宽度按触发器内容自适应（od-dropdown 默认 width:100% 会把筛选栏占满），
           白底与日期输入一致；上限沿用原 .pick 的 230px。 */
        .filters .od-dropdown {
            width: fit-content;
            max-width: min(100%, 230px);
            min-width: 0;
            --od-dropdown-control-bg: var(--paper);
        }
    }
    button:disabled {
        cursor: default;
        opacity: 0.48;
    }
    button:hover:enabled {
        background: var(--hover);
    }
    button:active:enabled {
        background: light-dark(#e9e9ea, #393a3c);
    }

    h2,
    .return {
        font-size: var(--fs-lg);
        font-weight: 600;
        line-height: 1.45;
        color: var(--ink);
        white-space: nowrap;
    }
    .empty h2 {
        font-size: var(--fs-xl);
        color: inherit;
        white-space: normal;
    }
    input[type='checkbox'] {
        width: 15px;
        height: 15px;
        accent-color: var(--accent);
        flex: none;
        cursor: pointer;
    }
    .scroll {
        overflow: auto;
        scrollbar-width: thin;
        scrollbar-color: var(--edge) transparent;
        overscroll-behavior: contain;
    }
    .danger {
        color: var(--danger) !important;
    }
    .danger:hover:enabled {
        background: var(--rose);
    }
    .link {
        color: var(--accent);
    }
    .empty {
        text-align: center;
        padding: 44px 12px;
        color: var(--muted);
        display: grid;
        justify-items: center;
        gap: 12px;
    }
    /* 底部渐变蒙版只用于执行历史列表，避免在阅读执行记录时盖住对话输入框 */
    .mainpane:has(.history-scroll)::after {
        content: '';
        position: absolute;
        inset: auto 0 0;
        height: 20px;
        pointer-events: none;
        background: linear-gradient(transparent, var(--paper));
    }
    .return:hover:enabled,
    .histactions button[aria-expanded='true'],
    .histactions .link:hover:enabled {
        color: var(--accent);
        background: var(--accent-tint);
    }
    .configtoggle:hover:enabled {
        background: transparent;
        color: var(--accent);
    }
    .centerbar {
        margin: 0;
    }
    /* 任务列表条目内部留白与相邻浮层间距：避免选中/hover 色块上下贴边 */
    .taskentry + .taskentry {
        margin-top: 2px;
    }
    /* 命名容器与 Tailwind 的 @container 类并存（未命名查询仍就近命中本容器），
       供详情头按与 .centercontent 相同的 .tm-center 断点切换顶部拖拽避让。
       @scope 内普通选择器不匹配作用域根，需用 :scope 指向 .tm-center 自身；
       container-type 必须显式声明：只写 container-name 时该元素不是容器，命名查询会静默失效。 */
    :scope {
        container-type: inline-size;
        container-name: tm-center;
    }
    /* 主窗口顶部有 32px（--od-titlebar-height）拖拽层及右上角窗口控制按钮覆盖在 iframe 上方，
       两端栏头统一让出拖拽区并保持等高，背景各自延伸到窗口顶部不断层，底线在同一条水平线上。
       底线在栏头底边，往下压 5px 靠 padding-bottom 与 min-height 同步 +5px 实现：
       内容区（min-height - padding-top - padding-bottom）仍是 36px，标题文本与按钮位置不变，
       避让拖拽区的 padding-top 也不动。 */
    .listbar,
    .detailhead {
        min-height: calc(var(--od-titlebar-height, 32px) + 41px);
        padding-top: var(--od-titlebar-height, 32px);
        padding-bottom: 5px;
    }
    /* 宽屏排序入口收进栏头图标按钮，独立 planbar 仅在窄屏承载「切换任务」下拉 */
    .planbar {
        display: none;
        min-height: 40px;
    }
    @container (max-width: 691px) {
        .planbar:not([data-empty]) {
            display: flex;
        }
    }
    /* 窄屏上下堆叠时详情头才离开窗口顶部；这里必须查 .tm-center 而不是更窄的 .mainpane */
    @container tm-center (max-width: 691px) {
        .detailhead {
            min-height: 44px;
            padding-top: 7px;
            padding-bottom: 7px;
        }
    }
    .plan-sort-slot {
        flex: none;
    }
    /* 栏头宽度不足时优先收起排序入口：entry.ts 实测标题是否被截断后写入 listbar-compact，
       让标题先完整显示；排序收起后标题仍放得下才出现，极窄宽度下标题继续走 truncate 兜底 */
    .listbar.listbar-compact .plan-sort-slot {
        display: none;
    }
    /* 筛选/排序下拉复用设置界面同款 dropdown-select：触发器呈 28×28 图标按钮，弹层保持组件原生外观。
       规则放在同一 @scope 内，避免 scope 内 button:hover 规则按接近度压过弹层选项样式。 */
    .plan-sort-select .od-dropdown {
        --od-dropdown-control-height: 28px;
        --od-dropdown-active: var(--hover);
        --od-dropdown-accent: var(--accent);
        --od-dropdown-surface: var(--paper);
        --od-dropdown-text: var(--text);
        --od-dropdown-border: var(--edge);
        width: 28px;
        color: var(--quiet);
    }
    .plan-sort-select .od-dropdown-control {
        width: 28px;
        min-width: 28px;
        height: 28px;
        min-height: 28px;
        padding: 0;
        justify-content: center;
        gap: 0;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--quiet);
    }
    .plan-sort-select .od-dropdown-value,
    .plan-sort-select .od-dropdown-chevron,
    .plan-sort-select .od-dropdown-panel .od-dropdown-leading {
        display: none;
    }
    .plan-sort-select .od-dropdown-leading {
        display: grid;
        place-items: center;
        font-size: 15px;
        color: inherit;
    }
    .plan-sort-select button.od-dropdown-control:hover:enabled,
    .plan-sort-select .od-dropdown-control[aria-expanded='true'] {
        background: var(--hover);
        color: var(--text);
    }
    .plan-sort-select button.od-dropdown-control:active:enabled {
        background: light-dark(#e9e6e3, #3e3c3b);
        color: var(--text);
    }
    .plan-sort-select button.od-dropdown-option:hover:enabled,
    .plan-sort-select .od-dropdown-option[data-active],
    .plan-sort-select .od-dropdown-option[aria-selected='true'] {
        background: var(--hover);
    }
    .plan-sort-select button.od-dropdown-option:active:enabled {
        background: light-dark(#e9e6e3, #3e3c3b);
    }
    #tm-create-btn {
        min-height: 28px;
        height: 28px;
        padding: 0 9px;
        border: 1px solid var(--edge);
        border-radius: 7px;
        background: var(--paper);
        color: var(--ink);
        font-size: var(--fs-md);
        font-weight: 500;
        line-height: 1;
        gap: 5px;
        white-space: nowrap;
    }
    #tm-create-btn .ico {
        font-size: 11px;
        color: var(--accent);
    }
    #tm-create-btn:hover:enabled {
        background: var(--hover);
        border-color: var(--edge);
        color: var(--ink);
    }
    #tm-create-btn:active:enabled {
        background: var(--rule);
        color: var(--ink);
    }
    /* 触控兜底不再作用于栏头：本机带触摸屏时 Chromium 命中 (pointer: coarse)，
       44px 的 min-height/min-width 会把排序触发器撑成 44×44，hover 灰底显形后
       比同排 28px 的控件大一圈（新建按钮踩过同一个坑）。排序触发器恢复
       .plan-sort-select .od-dropdown-control 的 28×28，与栏头其它控件等大。 */
    .tasklist [data-group] {
        color: var(--ink);
    }
    .taskentry {
        color: var(--text);
    }
    .taskentry .ico {
        color: var(--chat-ink3);
    }
    .taskentry .unread-num {
        color: var(--accent);
    }
    .tasklist .scroll {
        position: relative;
        overflow-anchor: none;
        isolation: isolate;
    }
    .plan-shift, .plan-close {
        animation: plan-shift 290ms cubic-bezier(.25,.78,.26,1) both;
    }
    .plan-close {
        animation-duration: 230ms;
        animation-delay: 110ms;
    }
    .plan-travel {
        position: relative;
        z-index: 3;
        animation: plan-travel 340ms cubic-bezier(.3,.08,.18,1) both;
    }
    .plan-enter {
        animation: plan-appear 180ms ease-out both;
    }
    .plan-enter.plan-archive {
        animation-duration: 160ms;
        animation-delay: 200ms;
    }
    .plan-leave {
        position: absolute;
        left: 0;
        width: 100%;
        overflow: clip;
        pointer-events: none;
        z-index: 2;
        animation: plan-appear 160ms ease-in reverse both;
    }
    .plan-leave > * {
        position: absolute;
        pointer-events: none;
    }
    @keyframes plan-shift {
        from { transform: translateY(var(--plan-offset)); }
    }
    @keyframes plan-travel {
        from { transform: translateY(var(--plan-offset)); }
        24%, 76% { box-shadow: 0 3px 12px var(--line), 0 0 0 1px var(--accent-border); }
    }
    @keyframes plan-appear {
        from { opacity: 0; }
    }
    @media (prefers-reduced-motion: reduce) {
        .tasklist * { animation: none !important; }
    }
    .plan-leave .taskentry,
    .taskentry[aria-current],
    .taskentry[aria-current]:hover:enabled {
        background: var(--accent-tint);
    }
    .plan-leave .taskentry strong,
    .taskentry[aria-current] strong {
        color: var(--text);
        font-weight: 600;
    }
    .detailhead small {
        font-size: var(--fs-md);
        white-space: nowrap;
        color: var(--quiet);
    }
    .configtoggle {
        font: inherit;
    }
    .config {
        border: 1px solid color-mix(in srgb, var(--accent-border) 62%, var(--rule));
        background: color-mix(in srgb, var(--accent-tint) 32%, var(--paper));
    }
    .centerbar,
    .detailhead h2 {
        font-size: var(--fs-xl);
        color: var(--text);
        letter-spacing: -0.2px;
    }
    .sectionbar h2,
    .history-head h2 {
        font-size: var(--fs-base);
        font-weight: 600;
    }
    .attrs .value {
        font-size: var(--fs-md);
    }
    .instructions .field {
        flex-direction: column;
        align-items: flex-start;
        border-left: 1px solid var(--rule);
        margin-left: -16px;
        padding-left: 20px;
        gap: 4px;
    }
    /* 启停提示叠放，按换行较多的一项占位。 */
    .instructions .field small > span {
        grid-area: 1 / 1;
    }
    .task-switch .toggle {
        background: light-dark(#d8d4ce, #4a4642);
    }
    .task-switch[aria-checked='true'] .toggle {
        background: var(--sp-color-primary, light-dark(#df4436, #e8563f));
    }
    .instructions .dial {
        stroke: var(--red);
    }
    .attrs .field {
        align-items: center;
        white-space: nowrap;
    }
    .attrs .keyline .ico {
        color: light-dark(#938d86, #a29c96);
    }
    .attrs [data-field='model'] .ico {
        color: var(--blue);
    }
    .attrs [data-field='delivery'] .ico {
        color: var(--green);
    }
    @container (max-width: 710px) {
        .instructions .field {
            padding-left: 14px;
            margin-left: -10px;
        }
    }
    @container (width < 520px) {
        .instructions .field {
            flex-direction: row;
            align-items: center;
            flex-wrap: wrap;
            gap: 5px 12px;
            margin: 0;
            padding: 11px 0 0;
            border-left: 0;
            border-top: 1px solid var(--rule);
        }
    }
    @container (min-width: 520px) and (max-width: 650px) {
        .instructions {
            grid-template-columns: minmax(0, 1fr) 138px;
            gap: 14px;
        }
        .instructions .field {
            justify-content: center;
            margin: 0;
        }
    }
    @container (max-width: 50em) {
        .attrs {
            grid-template-columns: max-content minmax(0, 1fr);
            gap: 9px 12px;
        }
        .attrs .field {
            display: grid;
            grid-column: 1 / -1;
            grid-template-columns: subgrid;
            column-gap: inherit;
        }
    }
    @container (max-width: 420px) {
        .instructions .field {
            column-gap: 9px;
        }
    }
    @container (max-width: 355px) {
        .instructions .field {
            display: grid;
            grid-template-columns: max-content minmax(0, 1fr);
            row-gap: 2px;
        }
        .instructions .field small {
            grid-column: 2;
        }
    }

    .detailpane :is(.record, .notice) {
        scroll-margin-top: var(--tools-height, 0px);
    }

    .keyline .ico,
    .task-actions .ico,
    .sectionbar .detail-action .ico,
    .histactions .ico,
    .record-actions {
        font-size: var(--glyph);
    }
    .glyph,
    .turn-options .ico {
        font-size: var(--glyph-lg);
    }
    .detailpane .detail-action,
    .histactions .run-action {
        padding-inline: 11px;
    }
    .histactions .subtle:hover:enabled {
        color: var(--text);
    }
    /* 立即执行/停止与「新建」按钮同一套描边白底样式（#tm-create-btn）：
       原先强调色浅底 + 强调色字在栏头里过于显眼。 */
    .histactions .run-action {
        height: 28px;
        min-height: 28px;
        padding: 0 9px;
        border: 1px solid var(--edge);
        border-radius: 7px;
        background: var(--paper);
        color: var(--ink);
        font-size: var(--fs-md);
        font-weight: 500;
        line-height: 1;
        gap: 5px;
        margin-left: 6px;
    }
    .histactions .run-action .ico {
        font-size: 11px;
        color: var(--accent);
    }
    .histactions .run-action:hover:enabled {
        background: var(--hover);
        border-color: var(--edge);
        color: var(--ink);
    }
    .histactions .run-action:active:enabled {
        background: var(--rule);
        color: var(--ink);
    }
    .histactions .run-action.danger {
        background: var(--paper);
        border-color: var(--edge);
        color: var(--ink);
    }
    @container (max-width: 650px) {
        .task-actions > button,
        .sectionbar .detail-action,
        .histactions button {
            padding-inline: 5px;
            min-height: 26px;
        }
        .detailpane .detail-action,
        .histactions .run-action {
            padding-inline: 8px;
        }
        .histactions .run-action {
            margin-left: 3px;
        }
    }
    @container (max-width: 440px) {
        .detailpane .histactions button:not(.run-action) .ico {
            display: none;
        }
    }
    @container (max-width: 355px) {
        .detailpane .detail-action,
        .histactions .run-action {
            padding-inline: 5px;
        }
        .detailpane .histactions button:not(.run-action) {
            padding-inline: 4px;
        }
    }
    .selection-scope .link {
        padding: 0 3px;
        font-size: var(--fs-md);
    }
    .stack {
        --indent: 7px;
        --space: 10px;
        /* 时间列宽度按当前 locale 实测（execution-list.ts 的 measureRunStampWidth 写入，
           含 3px 余量）；91px 仅作量不出来时的兜底。 */
        --stamp: var(--tm-run-stamp-width, 91px);
        --action-size: 28px;
        /* 行高 = run-line 21 + 上下 padding 6×2，marker-y 随之居中 */
        --row-height: 33px;
        --run-line: 21px;
        --summary-gap: calc((var(--action-size) - var(--run-line)) / 2 + 1px);
        --marker-y: calc(var(--row-height) / 2);
    }

    .record {
        --tools: var(--action-size);
    }
    .record:is(.anchored, .picked) {
        background: var(--accent-tint);
    }
    .record.anchored {
        box-shadow: inset 0 0 0 1px var(--accent-border);
    }

    .record.selecting {
        --tools: 0px;
    }
    .record > input {
        margin: calc(var(--marker-y) - 7.5px) 0 0 var(--indent);
    }
    .recordbtn {
        display: grid;
        grid-template-columns: 16px minmax(0, 1fr) var(--tools) var(--stamp);
        align-items: start;
        column-gap: var(--space);
        border: 0;
        /* 与侧边栏任务历史的条目同一档（.sb-task-name 取 --fs-md）：
           这里曾继承 .tm-root 的 --fs-base，执行历史条目比左侧任务列表大一档。 */
        font-size: var(--fs-md);
        font-weight: 400;
        line-height: var(--run-line);
        color: var(--soft);
        padding: calc(var(--marker-y) - var(--run-line) / 2) var(--indent);
    }
    .recordbtn:hover:enabled {
        background: transparent;
    }

    .record-actions {
        top: calc(var(--marker-y) - var(--action-size) / 2);
        right: calc(var(--indent) + var(--stamp) + 4px);
        opacity: 0;
        pointer-events: none;
    }
    .drop-task:hover:enabled,
    .record-actions:hover:enabled {
        color: var(--red);
        background: var(--rose);
    }
    .record:is(:hover, :has(:focus-visible)) .record-actions {
        opacity: 1;
        pointer-events: auto;
    }
    .fullsummary {
        max-width: min(460px, calc(100vw - 20px));
        padding: 11px 14px;
        border: 1px solid var(--line);
        box-shadow:
            0 4px 16px #0001,
            0 1px 4px #0001;
    }
    @container (max-width: 620px) {
        .stack {
            --space: 7px;
        }
    }
    @container (max-width: 500px) {
        .stack .recordbtn {
            grid-template-columns: 16px minmax(0, 1fr) var(--tools);
            row-gap: var(--summary-gap);
        }
        .stack .record-actions {
            right: var(--indent);
        }
    }

    .return .ico {
        font-size: calc(var(--fs-base) * 18 / 13);
    }
    /* 「上一次/下一次」按钮 hover 观感对齐侧边栏应用入口：#e9e9e9 蒙版、6px 圆角。
       up/down 图标在 24×24 viewBox 内左右各留 6/24 空白，不抵消会让蒙版左侧留空
       明显宽于右侧；负外边距同时收紧图标与文字间距。 */
    .turn-options button {
        border-radius: 6px;
    }
    .turn-options button:hover:enabled {
        color: var(--accent);
        background: light-dark(#e9e9e9, #393a3c);
    }
    /* hover 加深一档保留按压反馈（全局 active 与新 hover 同色会让按压无感） */
    .turn-options button:active:enabled {
        background: light-dark(#dcdcdc, #3e3f41);
    }
    .turn-options .ico {
        margin-inline: -0.25em -0.1em;
    }
}
.tm-fields > * {
    grid-column: 1/-1;
    min-width: 0;
    margin: 0;
}
.tm-fields > :is(:has(#tm-edit-workspace), :has(#tm-edit-model-picker)),
.tm-schedule-options .tm-edit-field:has(+ #tm-edit-timezone-field:not([hidden])),
#tm-edit-timezone-field {
    grid-column: auto;
}
#tm-edit-timezone-field[hidden] + .tm-model-effort-note {
    display: none;
}
.tm-fields #tm-edit-enabled {
    accent-color: #cc3625 !important;
}
.tm-fields .tm-time-schedule,
.tm-fields #tm-frequency-once .tm-edit-field {
    margin-bottom: 0;
}
.tm-fields .tm-time-schedule .tm-cron-preview:not(:empty):has(+ #tm-frequency-next-run:not([hidden])) {
    display: none;
}
.automation-conversation .od-final-result-label {
    display: none;
}
#tm-frequency-period-panel #tm-frequency-calendar-fields {
    display: contents;
}
#tm-frequency-period-panel #tm-frequency-time-field .od-dropdown {
    flex: 1;
}
.tm-fields #tm-frequency-calendar-fields > div {
    margin: 0;
    flex: 1 1 144px;
    min-width: 0;
}
@media (max-width: 500px) {
    .tm-dt-display-text {
        white-space: normal;
        overflow-wrap: anywhere;
    }
    .tm-editor .tm-fields {
        grid-template-columns: minmax(0, 1fr);
    }
}
@media (max-height: 900px) {
    .tm-editor .tm-editor-header {
        padding-block: 13px;
    }
    .tm-editor #tm-detail-footer {
        padding-block: 12px;
    }
    .tm-editor .tm-edit-textarea {
        min-height: 64px;
    }
    .tm-editor .tm-detail-body.tm-fields {
        padding-block: 14px;
        row-gap: 11px;
    }
}
.automation-conversation {
    min-width: 0;
    min-height: 0;
    font-size: var(--fs-base);
    color: var(--chat-ink2);
    /* 继承外层 .scroll 的颜色会让 Chromium 忽略 TaskView 自己的滚动条宽度。 */
    scrollbar-color: auto;
}
.automation-conversation #taskview-chat-history {
    container-type: inline-size;
}
.automation-conversation .od-assistant-output-flow > .markdown-body > h3:has(+ table) {
    line-height: 1.5 !important;
    margin-block: 16px 8px !important;
}
.automation-conversation .od-assistant-output-flow > .markdown-body > table {
    font-size: var(--fs-base) !important;
    line-height: 1.64;
    border-radius: 9px !important;
}
.automation-conversation .od-assistant-output-flow > .markdown-body > table :is(th, td) {
    vertical-align: top;
    overflow-wrap: anywhere;
    white-space: normal !important;
    padding: 6px 10px !important;
}
.automation-conversation .od-assistant-output-flow > .markdown-body > table th {
    font-size: var(--fs-md) !important;
}
.automation-conversation .markdown-body > table tr:has(> th:nth-child(3):last-child) > th:not(:last-child) {
    min-width: min(64px, 18cqi);
}
.automation-conversation .markdown-body > table th:nth-child(3):last-child {
    min-width: clamp(6em, 21cqi, 16em);
}
@container (max-width: 480px) {
    .automation-conversation .od-assistant-output-flow > .markdown-body > table :is(th, td) {
        padding-inline: 5px !important;
    }
}
.automation-conversation .od-assistant-output-flow > .markdown-body code:not(pre code) {
    background-color: light-dark(#f6f4f1, #393531) !important;
    color: light-dark(#695348, #e7d5c5) !important;
    font-weight: 400;
    box-decoration-break: clone;
}
.automation-conversation .od-user-msg {
    border-radius: 14px 14px 4px 14px;
}
.automation-conversation .od-user-msg .markdown-body {
    line-height: 1.65 !important;
}
.automation-conversation .markdown-body {
    font-size: var(--fs-base) !important;
    line-height: 1.75 !important;
}
.automation-conversation .markdown-body h1 {
    font-size: 1.25em !important;
    font-weight: 600 !important;
}
.automation-conversation .markdown-body h2 {
    font-size: 1.15em !important;
    font-weight: 600 !important;
}
.automation-conversation #taskview-scroll-controls {
    right: var(--inset);
    bottom: 10px;
    background: var(--paper);
    border: 1px solid var(--edge);
    width: 29px;
    height: 29px;
}
.automation-conversation #taskview-scroll-controls > :not(#taskview-scroll-to-bottom-button),
.automation-conversation #taskview-scroll-to-bottom-button span {
    display: none;
}
.automation-conversation #taskview-scroll-to-bottom-button {
    width: 100%;
    padding: 0;
    background: transparent;
    color: var(--soft);
}
/* 输入区底边留白由外层 .reader 的 pb-4 统一承担，内层只保留顶部呼吸位 */
.automation-conversation [data-agent-input-height-reference] > :has(> agent-input) {
    padding-block: 6px 0;
}
/* 自动化嵌入对话的紧凑输入框：视觉提示由覆盖层承担，原生透明 placeholder 不撑大 scrollHeight；
   仅压缩 visibility:hidden 的空态队列占位消除虚高，运行中可见的排队提示保持原高（见 agentinput.js updateInputState）。 */
.automation-conversation agent-input[compact] {
    font-size: var(--fs-base);
    line-height: 1.5;
}
.automation-conversation agent-input[compact] #agent-input-queue-hint[style*='visibility: hidden'] {
    height: 0 !important;
    min-height: 0 !important;
    margin: 0 !important;
    padding: 0 !important;
    border: 0 !important;
    overflow: hidden !important;
}
.automation-conversation agent-input[compact] #agent-input-textarea {
    min-height: 30px;
    padding-block: 5px;
}
/* textarea 默认 rows=2，height:auto 时 scrollHeight 至少两行；仅在空输入态锁定单行紧凑高度，输入文字后恢复自适应 */
.automation-conversation agent-input[compact] #agent-input-textarea:placeholder-shown {
    height: 32px !important;
}
.automation-conversation agent-input[compact] #agent-input-textarea::placeholder {
    font-size: 0;
    line-height: 0;
}
.automation-conversation agent-input[compact] .agent-input-placeholder {
    top: 5px;
}
.automation-conversation agent-input[compact] div:has(> #agent-input-file-tags) {
    padding-top: 6px;
    padding-bottom: 0;
}
.automation-conversation agent-input[compact] .agent-input-toolbar {
    padding: 0 10px 6px;
}
agent-input[compact] {
    display: block;
    font-size: 1rem;
    line-height: 1.5;
}
agent-input[compact] #agent-input-textarea:focus {
    outline: none;
}
agent-input[compact]
    :is(.agent-input-toolbar-left, .agent-input-footer, #agent-input-speech-btn, .agent-send-divider) {
    display: none !important;
}
agent-input[compact] .agent-input-toolbar {
    justify-content: flex-end;
}
agent-input[compact] :is(.agent-input-queue-hint-text, .agent-input-placeholder) {
    white-space: normal;
}
#tm-quick > agent-input .agent-input-placeholder {
    display: block;
    text-wrap: pretty;
}
#tm-quick > agent-input .agent-input-ph-key {
    margin-inline-end: 4px;
    vertical-align: middle;
}
/* 追问输入框与阅读页追问选项不再做 (pointer: coarse) 放大：本机带触摸屏时 Chromium 命中该
   媒体查询，agent-send-group 的 28px 发送/停止按钮会被 min-height:44px 撑成大块，
   输入框字号也被 !important 抬到 16px（桌面 Electron 上无 iOS 聚焦缩放问题）。
   栏头控件踩过同一个坑，这里与它们统一走默认尺寸。 */
/* 执行历史列表 ↔ 单条执行详情切换过渡：仅在 openRun / leaveRun 触发，方向相反。
   backwards 填充让动画结束后不残留 transform 包含块，避免影响对话内 fixed 弹层定位。 */
.tm-center .reader.tm-enter-reader {
    animation: tm-reader-enter 220ms cubic-bezier(0.22, 0.8, 0.26, 1) backwards;
}
.tm-center .history.tm-back-history {
    animation: tm-history-back 200ms cubic-bezier(0.22, 0.8, 0.26, 1) backwards;
}
@keyframes tm-reader-enter {
    from { opacity: 0; transform: translateX(16px); }
    to { opacity: 1; transform: translateX(0); }
}
@keyframes tm-history-back {
    from { opacity: 0; transform: translateX(-14px); }
    to { opacity: 1; transform: translateX(0); }
}
@media (prefers-reduced-motion: reduce) {
    .tm-center .reader.tm-enter-reader,
    .tm-center .history.tm-back-history {
        animation: none;
    }
}
`;
