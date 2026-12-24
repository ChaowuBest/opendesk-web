# OpenDesk Plugin

`@bitclub.ai/opendesk-plugin-sdk` is the public SDK for native OpenDesk plugins. It exports the plugin definition helpers, hook and contribution contracts, and package validation API.

```ts
import { definePlugin, OPENDESK_PLUGIN_HOOK_NAMES, tool } from '@bitclub.ai/opendesk-plugin-sdk';
import type {
    ChatMessage,
    PermissionRequest,
    PermissionRule,
    ReasoningEffort,
    ToolDefinition
} from '@bitclub.ai/opendesk-plugin-sdk';
```

These contracts are the same types used by OpenDesk itself. The package build bundles their declarations, so plugin
projects do not need to import files from the OpenDesk repository.

`OPENDESK_PLUGIN_HOOK_NAMES` is the runtime list of hook names accepted by the current API. TypeScript
plugins can use `PluginHookName` for the corresponding string-literal union.

`ToolDefinition` supports the same host-managed execution capabilities used by native tools: Agent visibility,
serial execution, declared permissions, incremental result updates, cancellation signals, cleanup, and CLI/GUI
renderers. OpenDesk adapts the public contract to its internal `BaseTool` runtime without exposing `TaskState`.

Validate a plugin package before publishing it:

```bash
opendesk-plugin-sdk validate ./my-plugin
```

## Appearance capability

Declare `appearance` in the manifest `capabilities` to customize the application look and feel. The surface is
opening up gradually; currently available:

```ts
export default definePlugin({
    id: 'my-brand',
    capabilities: ['appearance'],
    setup(ctx) {
        // A plain string, or a localized map keyed by BCP 47 language tags
        ctx.appearance.setAppTitle({ zh: '我的桌面', en: 'MyDesk' });
        ctx.appearance.setAppDescription({ zh: '一站式工作台', en: 'All-in-one workbench' });
        // Put Mail first and keep the relative order of all other apps.
        ctx.appearance.sortApplications((names) =>
            names.sort((a, b) => Number(b === 'mailbox') - Number(a === 'mailbox'))
        );

        // A single path for all themes...
        ctx.appearance.setAppLogo('./assets/logo.png');
        // ...or theme variants; a missing side reuses the other one
        ctx.appearance.setAppLogo({ dark: './assets/logo-dark.png', light: './assets/logo-light.png' });
    }
});
```

- `setAppTitle(title)` overrides the application title shown in the GUI top-left brand area (replaces "OpenDesk").
- `setAppDescription(description)` overrides the description shown below the title (replaces the default tagline).
  Both accept localized maps that resolve against the current UI language and re-resolve when the user switches
  languages.
- `setAppLogo(logoPath)` overrides the logo shown next to the title. Paths must be relative to the plugin root
  directory (where the manifest lives), be one of png/jpg/jpeg/svg/webp/gif/ico, and not exceed 2MB.
- `setAppLogo(undefined)` hides the brand logo in both the expanded and collapsed sidebar, across all themes.

For the title, description, and logo, the most recent setting wins. Disposing its `PluginRegistration` or
deactivating the plugin restores the default for that field.

`sortApplications(sortFunc)` receives a fresh array of all current GUI application bundle names, including hidden
entries. Return every name exactly once, in the desired order. The latest registration wins. Disposing it restores
the previous sorter or the default registration order. Invalid results are rejected at registration. If the callback
later throws or returns an invalid list, the menu uses registration order for that read. Visibility is unchanged.

## 灵感仓库

内置插件在 manifest 中声明 `system: true` 与 `capabilities` 中的 `registry`，然后在 `setup` 中注册仓库（后装插件不能注册灵感仓库）：

```ts
import { definePlugin } from '@bitclub.ai/opendesk-plugin-sdk';

export default definePlugin({
    id: 'team-inspiration',
    capabilities: ['registry'],
    setup(ctx) {
        ctx.registry.registerInspirationRegistry({
            id: 'examples',
            label: '团队灵感',
            catalogUrl: 'https://example.com/inspiration/catalog.json'
        });
    }
});
```

`catalogUrl` 指向符合[灵感社区清单协议](../../docs/specifications/inspiration_spec.md)的 HTTP(S) 清单。仓库中的案例会合并到灵感页面的社区目录，不写入用户的仓库设置。`id` 在插件内唯一；发布后应保持稳定，以保留已下载案例的来源归属。停用插件或释放注册句柄会移除仓库来源，但不会删除已下载的案例（对应清单缓存会被清理）。

注册灵感仓库仅对内置的 system 插件开放（清单声明 `system: true` 且启停固定，用户无法通过插件中心关闭它们），后装插件注册会被拒绝。宿主汇总所有插件的灵感仓库时最多取前 5 个，超出的仓库不会出现在灵感页。
