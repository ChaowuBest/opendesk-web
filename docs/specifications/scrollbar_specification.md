# OpenDesk 滚动条设计规范

## 概述

OpenDesk 使用 WebKit 自定义滚动条（`::-webkit-scrollbar` 伪元素），按区域的使用场景分为**两级**，并统一通过 `html[data-theme='dark']` 属性选择器适配深色/浅色模式。

---

## 一、分级设计

### 一级滚动条（Primary）：主导航区 & 主内容区

**适用场景**：侧边栏列表、主内容聊天区、邮件列表等需要频繁滚动的大面积区域。

| 属性                     | 浅色模式              | 深色模式                    |
| ------------------------ | --------------------- | --------------------------- |
| `width`（纵向）          | 4px                   | 4px                         |
| `height`（横向）         | 4px                   | 4px                         |
| `track background`       | `transparent`         | `transparent`               |
| `thumb background`       | `rgba(0, 0, 0, 0.12)` | `rgba(255, 255, 255, 0.18)` |
| `thumb:hover background` | `rgba(0, 0, 0, 0.22)` | `rgba(255, 255, 255, 0.28)` |
| `thumb border-radius`    | `4px`                 | `4px`                       |

**代码模板**：

```css
/* 浅色模式 - custom.css */
.primary-scroll::-webkit-scrollbar {
    /* 纵向 width、横向 height 必须成对给：只写 width 时横向滚动条会退回系统默认粗细（约 15px） */
    width: 4px;
    height: 4px;
}
.primary-scroll::-webkit-scrollbar-track {
    background: transparent;
}
.primary-scroll::-webkit-scrollbar-thumb {
    background: rgba(0, 0, 0, 0.12);
    border-radius: 4px;
}
.primary-scroll::-webkit-scrollbar-thumb:hover {
    background: rgba(0, 0, 0, 0.22);
}

/* 深色模式 - theme-dark.css */
html[data-theme='dark'] .primary-scroll::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.18) !important;
}
html[data-theme='dark'] .primary-scroll::-webkit-scrollbar-thumb:hover {
    background: rgba(255, 255, 255, 0.28) !important;
}
```

**已有参考**：`#task-list-container .sb-task-groups`（侧边栏任务历史）、`#taskview-chat-history`（TaskView）

> **注意**：当内容区宽度达到 6px 以上的视觉需求时（如 TaskView 主聊天区），可将 `width` 调整为 4px 或 6px。
> 圆角统一写 `999px`（两端全圆），不要按「宽度的一半」逐档折算——宽度改档时不必同步改圆角，
> 也就不会出现某项忘了跟着改、画成方头的情况。

#### 窄滚动条令牌（推荐写法）

侧边栏任务历史与 TaskView 对话历史共用同一组颜色令牌，避免两处各写一份 rgba 而走样：

| 令牌                         | 定义位置                             | 浅色                  | 深色                        |
| ---------------------------- | ------------------------------------ | --------------------- | --------------------------- |
| `--od-scrollbar-size`        | `theme.css` 的 `:root`（与主题无关） | `4px`                 | 同左                        |
| `--od-scrollbar-size-roomy`  | `theme.css` 的 `:root`（与主题无关） | `6px`                 | 同左                        |
| `--od-scrollbar-thumb`       | `theme.css` 对应主题块               | `rgba(0, 0, 0, 0.14)` | `rgba(255, 255, 255, 0.18)` |
| `--od-scrollbar-thumb-hover` | `theme.css` 对应主题块               | `rgba(0, 0, 0, 0.24)` | `rgba(255, 255, 255, 0.28)` |

尺寸分两档的原因：侧边栏是紧凑列表，4px 足够；TaskView 主对话区宽度大、内容长，
同样的 4px 在宽容器里显得过于纤细（曾被反馈「右侧面板收起后滚动条特别窄」），
取 6px 更协调。颜色两档共用。

```css
/* custom.css —— 颜色共用一份声明（浅色/深色通吃），尺寸按区域分档 */
#task-list-container .sb-task-groups::-webkit-scrollbar {
    width: var(--od-scrollbar-size);
    height: var(--od-scrollbar-size);
}
#taskview-chat-history::-webkit-scrollbar {
    width: var(--od-scrollbar-size-roomy);
    height: var(--od-scrollbar-size-roomy);
}
#task-list-container .sb-task-groups::-webkit-scrollbar-thumb,
#taskview-chat-history::-webkit-scrollbar-thumb {
    background: var(--od-scrollbar-thumb);
    border-radius: 999px;
}
```

> **两个坑**（均为 Electron 39.8 / Chromium 142 / Windows 实测）：
>
> 1. 尺寸令牌必须定义在 `:root`。只写在 `html[data-theme='light']` 里，
>    深色主题下变量无值 → `width: var(...)` 整条声明失效 → 滚动条回退成 15px 系统样式。
> 2. **不要给滚动容器写 `scrollbar-width`（非 `auto` 值）或 `scrollbar-color`。** 实测这两者
>    任意一个在元素自身（或祖先）上生效，同元素的 `::-webkit-scrollbar { width }` 就会被整个忽略，
>    退回系统样式。这是「明明写了 4px 却量到 10px / 15px」最常见的原因。二者互不覆盖、各自生效，
>    最终宽度看 `scrollbar-width`：写了 `thin` 就是 10px，没写就是 15px。
>
> | 写法                          | 实测宽度           | 箭头 |
> | ----------------------------- | ------------------ | ---- |
> | 不写任何滚动条样式            | 15px               | 有   |
> | 仅 `scrollbar-width: thin`    | 10px               | 有   |
> | 仅 `scrollbar-color`          | 15px               | 有   |
> | 仅 `::-webkit-scrollbar` 4px  | 4px                | 无   |
> | `scrollbar-width: thin` + 4px | 10px（4px 被忽略） | 有   |
> | `scrollbar-color` + 4px       | 15px（4px 被忽略） | 有   |
>
> `scrollbar-width: thin` 虽然比默认细，但仍带无法去除的上下箭头且宽出一倍多，
> 因此本项目一律不采用，只走 `::-webkit-scrollbar`。

#### 滚动条占位导致的横向跳动：`scrollbar-gutter: stable`

`overflow-y: auto` 的滚动条**只在溢出时才占布局宽度**。列表内容长度会变（展开/收起工作空间、
增删任务），于是同一个容器在「无滚动条」和「有滚动条」两态之间反复切换，内部内容整体横向
平移一个滚动条宽度——侧边栏任务历史展开工作空间时就会被看到「跳一下」。

修法是给滚动容器加 `scrollbar-gutter: stable`，让槽位常驻：

```css
.sb-task-groups {
    overflow-y: auto;
    scrollbar-gutter: stable;
    /* 槽位宽与滚动条同源，别写死像素 */
}
```

Electron 39.8.10 / Chromium 142 / win32 实测（容器 212px 含 padding，滚动条 4px、内容 200px）：

| 写法                         | 无溢出时内容宽 | 溢出时内容宽 | 两态是否跳动   |
| ---------------------------- | -------------- | ------------ | -------------- |
| `overflow-y: auto`           | 200px          | 196px        | 是（左移 4px） |
| `+ scrollbar-gutter: stable` | 196px          | 196px        | 否             |
| `overflow-y: scroll`         | 196px          | 196px        | 否（不推荐）   |

`scrollbar-gutter` 与 `::-webkit-scrollbar { width }` **可以共存**：槽位宽度就是自定义滚动条宽度
（4px），不会被退回系统宽度。会压制 `::-webkit-scrollbar` 的只有 `scrollbar-width` / `scrollbar-color`，
所以本文档前面那条约束依然成立。

> 不推荐用 `overflow-y: scroll` 换同样效果：它让滚动条与轨道永久可见，空列表也画一条无意义的空轨。
>
> 槽位常驻后，**同一列里与滚动容器平级对齐的元素（如 `.sb-task-list-header` 的切换胶囊）
> 要把槽位宽度一起算进右侧留白**，否则它们会比任务行右探一个滚动条宽度。
> 侧边栏的做法是把槽位提成令牌 `--sb-history-scroll-rail: var(--od-scrollbar-size)`，
> 标题行写成 `calc(var(--sb-history-end-inset) + var(--sb-history-scroll-rail))`。
>
> **这条补偿是无条件的，跨平台要重新量。** 它假设滚动容器真的预留了槽位：只要槽位实际为 0
> ——滚动条是覆盖式的（不占布局宽度，见上文 macOS），或该平台不支持 `scrollbar-gutter`——
> 列表就不预留而标题行照加，会反过来内缩一个槽位宽，与 Windows 上的错位方向相反。
> 上表全部是 win32 实测值，其它平台的槽位宽度请按目标平台重新量。
>
> 不必给这一点加 `var(--sb-history-scroll-rail, ...)` 之类的 fallback 兜底：标题行用的三个变量
> （`--sb-content-start-inset` / `--sb-history-end-inset` / `--sb-history-scroll-rail`）都定义在
> `.sb-task-container` 上、靠继承拿到，同生共死。实测把 header 移出该容器后 `padding-inline`
> 整条失效变 0，单给 rail 兜底并不能救回来。

---

### 二级滚动条（Compact）：面板 / 弹窗 / 小区域

**适用场景**：技能面板、子任务分组、弹窗列表、代码块内部等紧凑区域。

| 属性                     | 浅色模式                                    | 深色模式                    |
| ------------------------ | ------------------------------------------- | --------------------------- |
| `width`（纵向）          | 3–4px                                       | 3–4px                       |
| `height`（横向）         | 与 `width` 相同                             | 与 `width` 相同             |
| `track background`       | `transparent`                               | `transparent`               |
| `thumb background`       | 实色灰（`#d1d5db` / `#e5e7eb` / `#cbd5e1`） | `rgba(255, 255, 255, 0.18)` |
| `thumb:hover background` | —（或略深一级灰）                           | `rgba(255, 255, 255, 0.28)` |
| `thumb border-radius`    | `2px`                                       | `2px`                       |

**代码模板**：

```css
/* 浅色模式 - custom.css */
.compact-scroll::-webkit-scrollbar {
    /* 纵向 width、横向 height 必须成对给：只写 width 时横向滚动条会退回系统默认粗细（约 15px） */
    width: 4px;
    height: 4px;
}
.compact-scroll::-webkit-scrollbar-track {
    background: transparent;
}
.compact-scroll::-webkit-scrollbar-thumb {
    background: #d1d5db;
    border-radius: 2px;
}

/* 深色模式 - theme-dark.css */
html[data-theme='dark'] .compact-scroll::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.18) !important;
}
html[data-theme='dark'] .compact-scroll::-webkit-scrollbar-thumb:hover {
    background: rgba(255, 255, 255, 0.28) !important;
}
```

**已有参考**：`.skill-panel-list`、`.subtask-group-scroll`、`.sb-app-popover-visible`、代码块 `.code-block-body`

---

## 二、深色/浅色模式适配机制

### 主题切换方式

通过 `<html>` 元素的 `data-theme` 属性标识当前主题：

- 浅色模式：`<html>`（无 `data-theme` 属性，或 `data-theme="light"`）
- 深色模式：`<html data-theme="dark">`

### CSS 编写规则

1. **浅色模式样式**写在 `src/renderer/styles/custom.css`，不加主题选择器前缀
2. **深色模式覆盖样式**写在 `src/renderer/theme/theme-dark.css`，必须加 `html[data-theme='dark']` 前缀
3. 深色模式下只需覆盖颜色相关的属性（`background`），`width`、`border-radius`、`track` 等结构属性保持不变，由浅色模式统一定义
4. 深色模式覆盖需加 `!important`，因为浅色模式选择器可能与 Web Component 的 Shadow DOM 穿透叠加

### 颜色语义

| 模式 | thumb 颜色               | hover 颜色               | 设计意图                           |
| ---- | ------------------------ | ------------------------ | ---------------------------------- |
| 浅色 | `rgba(0,0,0,0.12)`       | `rgba(0,0,0,0.22)`       | 低调融入浅色背景，hover 时略微加深 |
| 深色 | `rgba(255,255,255,0.18)` | `rgba(255,255,255,0.28)` | 在深色背景上有足够对比度但不刺眼   |

- 二级滚动条浅色模式下使用实色灰（如 `#d1d5db`），在紧凑区域提供更稳定的视觉锚点
- 深色模式下统一使用半透明白色，与一级滚动条保持一致的颜色体系

---

## 三、最佳实践

### 要做的事

- 为所有预期的滚动区域显式定义 `::-webkit-scrollbar` 样式
- `width`（纵向）与 `height`（横向）必须成对给：只写 `width` 时横向滚动条会退回系统默认粗细（约 15px），
  比纵向粗一大截（曾多次被反馈为「横向进度条太粗」）
- Track 始终设为 `transparent`，保持界面干净
- 使用 `rgba()` 而非固定颜色值，确保在不同背景下都自然融入
- `border-radius` 设为 `width` 的一半或等于 `width`，形成圆角/圆形 thumb
- 浅色和深色模式的样式分别写在对应文件中

### 不要做的事

- 不要在深色模式 CSS 中重复定义 `width`、`height`、`border-radius` 等结构属性；
  深色文件只覆盖颜色（历史上 `details [class*='overflow-y-auto']` 一组曾把 `width` 留在深色文件，
  导致浅色主题下这些容器整体回退系统默认滚动条）
- 不要只给 `width` 而漏掉 `height`（横向滚动条会明显变粗）
- 不要使用过于鲜艳或饱和度高的 thumb 颜色
- 不要忘记加 `!important`（深色覆盖时）
- 不要将滚动条宽度设得过大（>8px），会破坏界面紧凑感

---

## 四、文件位置约定

| 文件                                       | 内容                                                        |
| ------------------------------------------ | ----------------------------------------------------------- |
| `src/renderer/styles/custom.css`           | 浅色模式滚动条样式                                          |
| `src/renderer/theme/theme-dark.css`        | 深色模式滚动条覆盖样式                                      |
| `src/renderer/theme/theme.css`             | CSS 变量定义（含 `--od-scrollbar-*` 令牌）                  |
| `src/renderer/components/taskartifacts.ts` | TaskArtifacts 组件样式（写在 shadow root 的内联 `<style>`） |

> 组件内联样式里的滚动条规则同样引用 `--od-scrollbar-*`：自定义属性是可继承属性，
> 会穿透 shadow 边界（实测 `--od-scrollbar-size-roomy` 在 shadow root 内解析为 6px）。

---

## 五、引用对照表

| 组件                                                                        | 分级 | 宽度 | 浅色 thumb             | 深色 thumb               | 圆角  |
| --------------------------------------------------------------------------- | ---- | ---- | ---------------------- | ------------------------ | ----- |
| `#task-list-container .sb-task-groups`（侧边栏任务历史）                    | 一级 | 4px  | `--od-scrollbar-thumb` | `--od-scrollbar-thumb`   | 999px |
| `#taskview-chat-history`（TaskView 主对话区）                               | 一级 | 6px  | `--od-scrollbar-thumb` | `--od-scrollbar-thumb`   | 999px |
| `.tab-content`（TaskArtifacts 右侧面板标签页）                              | 一级 | 6px  | `--od-scrollbar-thumb` | `--od-scrollbar-thumb`   | 999px |
| `.changes-file-list`（TaskArtifacts 变更文件列表）                          | 一级 | 6px  | `--od-scrollbar-thumb` | `--od-scrollbar-thumb`   | 999px |
| `.skill-panel-list`                                                         | 二级 | 4px  | `#e5e7eb`              | `rgba(255,255,255,0.18)` | 2px   |
| `.subtask-group-scroll`                                                     | 二级 | 3px  | `#e5e7eb`              | `rgba(255,255,255,0.18)` | 2px   |
| `.sb-app-popover-visible`                                                   | 二级 | 4px  | `#d1d5db`              | —                        | 2px   |
| `.code-block-body`                                                          | 二级 | 4px  | `#d1d5db`              | `rgba(255,255,255,0.18)` | 2px   |
| `.compact-scroll`（可复用工具类）                                           | 二级 | 4px  | `#d1d5db`              | `rgba(255,255,255,0.18)` | 2px   |
| `.od-sp-scroll`（设置面板系列弹窗）                                         | 二级 | 4px  | `#d1d5db`              | `rgba(255,255,255,0.18)` | 2px   |
| `.pt-content`（记忆面板-画像内容区）                                        | 一级 | 8px  | `rgba(0,0,0,0.12)`     | `rgba(255,255,255,0.18)` | 8px   |
| `.facts-body`（记忆面板-事实时间线）                                        | 一级 | 8px  | `rgba(0,0,0,0.12)`     | `rgba(255,255,255,0.18)` | 8px   |
| `.ed-area`（记忆面板-编辑框）                                               | 二级 | 8px  | `#d1d5db`              | `rgba(255,255,255,0.18)` | 4px   |
| `details [class*='overflow-y-auto']`（工具调用详情卡片，如子任务/终端卡片） | 二级 | 4px  | `#d1d5db`              | `rgba(255,255,255,0.18)` | 2px   |
