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
@scope (.tm-center) to (task-view) {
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
            padding: 4px 8px;
            min-height: 31px;
        }
        .filters input[type='date'],
        .taskselector select {
            padding: 5px 10px;
            background: var(--paper);
            border: 1px solid var(--rule);
            border-radius: 7px;
            line-height: 1.5;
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

    h2 {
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
    .mainpane:has(.detailpane)::after {
        content: '';
        position: absolute;
        inset: auto 0 0;
        height: 20px;
        pointer-events: none;
        background: linear-gradient(transparent, var(--paper));
    }
    .centerbar .btn:hover:enabled,
    .return:hover:enabled,
    .histactions button[aria-expanded='true'],
    .histactions .link:hover:enabled {
        color: var(--accent);
        background: var(--accent-tint);
    }
    .configtoggle:hover:enabled,
    .centertabs button:hover:enabled {
        background: transparent;
        color: var(--accent);
    }
    .centertabs button[aria-current]::after {
        content: '';
        position: absolute;
        inset: auto 0 -9px;
        height: 2px;
        border-radius: 2px;
        background: var(--red);
    }
    .taskentry[aria-current],
    .taskentry[aria-current]:hover:enabled {
        background: var(--accent-tint);
    }
    .taskentry[aria-current] strong {
        color: var(--accent);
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
    .detailhead h2 {
        font-size: calc(var(--fs-base) * 18 / 13);
        color: var(--text);
        letter-spacing: -0.2px;
    }
    .instructions .field {
        flex-direction: column;
        align-items: flex-start;
        border-left: 1px solid var(--rule);
        margin-left: -16px;
        padding-left: 20px;
        gap: 4px;
    }
    .instructions .dial {
        stroke: var(--red);
    }
    .attrs .field {
        align-items: center;
        white-space: nowrap;
    }
    .attrs [data-field='space'] .value {
        direction: rtl;
        text-align: left;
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

    #page:has(.detailhead) {
        scroll-padding-top: calc(var(--title-height, 0px) + 8px);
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
    .centerbar .btn .ico,
    .glyph,
    .turn-options .icon {
        font-size: var(--glyph-lg);
    }
    .detailpane .detail-action,
    .histactions .run-action {
        padding-inline: 11px;
    }
    .histactions .subtle:hover:enabled {
        color: var(--text);
    }
    .histactions .run-action {
        background: var(--accent-tint);
        color: var(--accent);
        font-weight: 500;
        margin-left: 6px;
        border-radius: 8px;
    }
    .histactions .run-action:hover:enabled {
        background: color-mix(in srgb, var(--accent-tint) 45%, var(--accent-border));
    }
    .histactions .run-action:active:enabled {
        background: var(--accent-border);
    }
    .histactions .run-action.danger {
        background: var(--rose);
        border-color: var(--accent-border);
    }
    @container (max-width: 650px) {
        .task-actions > button,
        .sectionbar .detail-action,
        .histactions button {
            padding-inline: 5px;
            min-height: 30px;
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
        .detailhead h2 {
            font-size: var(--fs-xl);
        }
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
        --stamp: 100px;
        --action-size: 28px;
        --row-height: 40px;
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
        right: calc(var(--indent) + var(--stamp) + var(--space));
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
    @media (hover: none), (pointer: coarse) {
        .stack {
            --row-height: 46px;
            --action-size: 36px;
        }
        .record .record-actions {
            opacity: 1;
            pointer-events: auto;
        }
    }
    @container (max-width: 620px) {
        .stack {
            --space: 7px;
            --stamp: 91px;
        }
        .recordbtn {
            font-size: calc(var(--fs-base) * 12.5 / 13);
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

    .homebody:has(.template) {
        min-height: 100%;
        background: light-dark(#fafafa, #1e1e1e);
    }
    .template h2,
    .tm-tpl-header {
        color: light-dark(#1d1d1f, var(--ink));
    }
    .taskcard {
        border-color: light-dark(#ebebeb, var(--line));
        background: var(--paper);
    }
    .taskcard:hover:enabled {
        background: light-dark(#f5f5f7, var(--hover));
        border-color: light-dark(#d1d1d6, var(--edge));
        box-shadow: 0 2px 8px #0000000a;
    }
    .kind.scheduled {
        background: light-dark(#eff6ff, #2c3a53);
        color: light-dark(#2563eb, var(--blue));
    }
    .kind.cron {
        background: light-dark(#f0fdf4, #213d32);
        color: light-dark(#16a34a, var(--green));
    }
    .kind.event {
        background: light-dark(#fff7ed, #413220);
        color: light-dark(#ea580c, #f2bb5c);
    }

    .tm-tpl-desc {
        color: light-dark(#8e8e93, var(--muted));
    }
    .return .ico {
        font-size: calc(var(--fs-base) * 18 / 13);
    }
    .turn-options .icon:hover:enabled {
        color: var(--accent);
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
    .tm-editor .tm-detail-header {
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
.automation-conversation [data-agent-input-height-reference] > :has(> agent-input) {
    padding-block: 9px 0;
}
.automation-conversation agent-input {
    display: block;
}
.automation-conversation[streaming] agent-input {
    font-size: 1rem;
    line-height: 1.5;
}
.automation-conversation #agent-input-textarea:focus {
    outline: none;
}
.automation-conversation
    :is(.agent-input-toolbar-left, .agent-input-footer, #agent-input-speech-btn, .agent-send-divider) {
    display: none !important;
}
.automation-conversation .agent-input-toolbar {
    justify-content: flex-end;
}
.automation-conversation :is(.agent-input-queue-hint-text, .agent-input-placeholder) {
    white-space: normal;
}
/* 运行时沿用 AgentInput 的提示、输入区和工具栏布局，空闲时才压缩为一行。 */
@scope (.automation-conversation:not([streaming])) {
    #agent-input-container {
        border-radius: 17px;
        padding: 7px 9px;
        box-shadow: 0 2px 10px #00000008;
        background: var(--paper);
        border: 1px solid var(--edge);
    }
    #agent-input-container > div {
        border: none;
        box-shadow: none;
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        border-radius: 0;
        background: none;
        overflow: visible;
    }
    #agent-input-container > div > div:has(#agent-input-textarea) {
        padding: 0 5px;
    }
    #agent-input-container > div:has(#agent-input-textarea:not(:placeholder-shown)) {
        display: block;
    }
    .relative:has(> #agent-input-textarea) {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
    }
    #agent-input-textarea {
        grid-area: 1 / 1;
        display: block;
    }
    #agent-input-textarea:placeholder-shown {
        min-height: 23px !important;
    }
    /* Let the shortcut hint size the empty composer when it wraps on narrow screens. */
    #agent-input-container .agent-input-placeholder {
        grid-area: 1 / 1;
        position: static;
        align-self: center;
        word-break: keep-all;
        overflow-wrap: anywhere;
        display: block;
    }
    #agent-input-textarea:not(:placeholder-shown) ~ .agent-input-placeholder {
        display: none;
    }
    .agent-input-toolbar {
        padding: 0;
        min-height: 0;
        margin: 0;
        align-self: center;
        border: none;
    }
    #agent-input-container:has(#agent-input-textarea:not(:placeholder-shown)) .agent-input-toolbar {
        margin-top: 6px;
    }
    #agent-input-image-previews {
        grid-column: 1/-1;
    }
    .agent-send-group button {
        gap: 5px;
        height: 28px;
        min-height: 28px;
        border: none;
        line-height: 1;
        padding: 0 11px;
        border-radius: 8px 2px 2px 8px;
        font-size: var(--fs-md);
        font-weight: 600;
        white-space: nowrap;
    }
    .agent-send-btn i {
        font-size: 11px;
    }
    .agent-send-group .agent-clear-btn {
        width: 28px;
        border-radius: 2px 8px 8px 2px;
        padding: 0;
    }
    .agent-send-group button:disabled {
        opacity: 1;
        color: light-dark(#b4afa9, #a19d99);
        background: light-dark(#f1efec, #393836);
    }
    #agent-input-container:focus-within {
        border-color: color-mix(in srgb, var(--accent) 56%, var(--rule));
    }
    .agent-send-btn:enabled {
        color: var(--paper);
        background: var(--ink);
    }
    .agent-clear-btn:enabled {
        background: #b03a3a;
        color: white;
    }
    .agent-send-group button:enabled:hover {
        filter: brightness(1.18);
    }
}
@media (pointer: coarse) {
    .automation-conversation .agent-send-group button,
    .tm-center .reader .turn-options .icon {
        min-width: 44px;
        min-height: 44px;
    }
    .automation-conversation #agent-input-textarea {
        font-size: 16px !important;
    }
}
`;
