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

export const enUs: Record<string, string> = {
    'renderer.skill.toolParam.adminconsole/downloadAttachment/attachmentId':
        'Attachment ID from attachments[].attachment_id in the list or detail results.',
    'renderer.skill.toolParam.adminconsole/downloadAttachment/path':
        'Local destination file path, either absolute or relative to the workspace, such as /path/to/attachment_name.txt.',
    'renderer.skill.toolParam.adminconsole/getBugDetails/id':
        'Feedback record ID from the id field in the list results.',
    'renderer.skill.toolParam.adminconsole/getRequirementDetails/id':
        'Feedback record ID from the id field in the list results.',
    'renderer.skill.toolParam.adminconsole/listRecentBugs/limit':
        'Number of records to return. Defaults to 20, up to 100.',
    'renderer.skill.toolParam.adminconsole/listRecentBugs/offset':
        'Pagination offset. Starts at 0. Increase by limit until all records in total have been retrieved.',
    'renderer.skill.toolParam.adminconsole/listRecentRequirements/limit':
        'Number of records to return. Defaults to 20, up to 100.',
    'renderer.skill.toolParam.adminconsole/listRecentRequirements/offset':
        'Pagination offset. Starts at 0. Increase by limit until all records in total have been retrieved.',
    'renderer.skill.toolParam.channelmgr/getChannelConfig/channelId': 'Message channel ID, such as "feishu".',
    'renderer.skill.toolParam.channelmgr/installChannelPlugin/spec':
        'OpenDesk plugin to install: a local directory, .tgz file, URL, or npm package name.',
    'renderer.skill.toolParam.channelmgr/setChannelConfig/channelId': 'Message channel ID, such as "feishu".',
    'renderer.skill.toolParam.channelmgr/setChannelConfig/config':
        'Channel configuration as a JSON object. Saved under applications.channelmgr.<channelId> in settings.json.',
    'renderer.skill.toolParam.channelmgr/toggleChannelPlugin/enabled': 'Set to true to enable or false to disable.',
    'renderer.skill.toolParam.channelmgr/toggleChannelPlugin/id': 'Plugin ID.',
    'renderer.skill.toolParam.channelmgr/uninstallChannelPlugin/id':
        'ID of the plugin to uninstall, as returned by listChannelPlugins.',
    'renderer.skill.toolParam.devicemgr/approveDevicePairing/requestId': '${description}',
    'renderer.skill.toolParam.devicemgr/invokeDeviceCommand/command': '${description}',
    'renderer.skill.toolParam.devicemgr/invokeDeviceCommand/nodeId': '${description}',
    'renderer.skill.toolParam.devicemgr/invokeDeviceCommand/params': '${description}',
    'renderer.skill.toolParam.devicemgr/invokeDeviceCommand/timeoutMs': '${description}',
    'renderer.skill.toolParam.devicemgr/rejectDevicePairing/requestId': '${description}',
    'renderer.skill.toolParam.mcpmgr/deleteMcpServer/nameOrId': '${description}',
    'renderer.skill.toolParam.mcpmgr/getMcpRegistryEntry/id': '${description}',
    'renderer.skill.toolParam.mcpmgr/getMcpRegistryEntry/registryId': '${description}',
    'renderer.skill.toolParam.mcpmgr/importMcpServersFromJson/jsonConfig': '${description}',
    'renderer.skill.toolParam.mcpmgr/reconnectMcpServer/nameOrId': '${description}',
    'renderer.skill.toolParam.mcpmgr/searchMcpRegistry/cursor': '${description}',
    'renderer.skill.toolParam.mcpmgr/searchMcpRegistry/limit': '${description}',
    'renderer.skill.toolParam.mcpmgr/searchMcpRegistry/page': '${description}',
    'renderer.skill.toolParam.mcpmgr/searchMcpRegistry/query': '${description}',
    'renderer.skill.toolParam.mcpmgr/searchMcpRegistry/registryId': '${description}',
    'renderer.skill.toolParam.mcpmgr/toggleMcpServer/enabled': '${description}',
    'renderer.skill.toolParam.mcpmgr/toggleMcpServer/nameOrId': '${description}',
    'renderer.skill.toolParam.mcpmgr/updateMcpServer/args': '${description}',
    'renderer.skill.toolParam.mcpmgr/updateMcpServer/command': '${description}',
    'renderer.skill.toolParam.mcpmgr/updateMcpServer/cwd': '${description}',
    'renderer.skill.toolParam.mcpmgr/updateMcpServer/enabled': '${description}',
    'renderer.skill.toolParam.mcpmgr/updateMcpServer/env': '${description}',
    'renderer.skill.toolParam.mcpmgr/updateMcpServer/headers': '${description}',
    'renderer.skill.toolParam.mcpmgr/updateMcpServer/name': '${description}',
    'renderer.skill.toolParam.mcpmgr/updateMcpServer/nameOrId': '${description}',
    'renderer.skill.toolParam.mcpmgr/updateMcpServer/transport': '${description}',
    'renderer.skill.toolParam.mcpmgr/updateMcpServer/url': '${description}',
    'renderer.skill.toolParam.pluginmgr/getPluginDetails/id': '${description}',
    'renderer.skill.toolParam.pluginmgr/installPlugin/spec': '${description}',
    'renderer.skill.toolParam.pluginmgr/listPlugins/enabled': '${description}',
    'renderer.skill.toolParam.pluginmgr/listPlugins/source': '${description}',
    'renderer.skill.toolParam.pluginmgr/setPluginEnabled/enabled': '${description}',
    'renderer.skill.toolParam.pluginmgr/setPluginEnabled/id': '${description}',
    'renderer.skill.toolParam.pluginmgr/uninstallPlugin/id': '${description}',
    'renderer.skill.toolParam.soul/createSoul/author': 'Persona author.',
    'renderer.skill.toolParam.soul/createSoul/body':
        'Full persona definition in Markdown, including personality, tone, expertise, and behavioral guidelines.',
    'renderer.skill.toolParam.soul/createSoul/description': 'Short description of the persona.',
    'renderer.skill.toolParam.soul/createSoul/name':
        'Persona display name shown to users, such as "Alex" or "Code Expert".',
    'renderer.skill.toolParam.soul/deleteSoul/uid':
        'UID of the persona to delete. The default persona (uid "default") cannot be deleted.',
    'renderer.skill.toolParam.soul/getSoul/uid': 'Unique persona ID (uid).',
    'renderer.skill.toolParam.soul/switchSoul/uid': 'UID of the persona to switch to.',
    'renderer.skill.toolParam.soul/updateSoul/body': 'Updated persona definition in Markdown.',
    'renderer.skill.toolParam.soul/updateSoul/description': 'Updated description.',
    'renderer.skill.toolParam.soul/updateSoul/name': 'New display name.',
    'renderer.skill.toolParam.soul/updateSoul/uid': 'UID of the persona to update.',
    'renderer.skill.toolParam.appmgr/getAppInfo/bundleName': 'Application package name (bundleName).',
    'renderer.skill.toolParam.appmgr/installApp/zipPath': 'Path to a local OpenDesk application ZIP file.',
    'renderer.skill.toolParam.browser/click/target':
        'Element to click, specified by a snapshot reference such as e3 or a CSS selector.',
    'renderer.skill.toolParam.browser/click/button': 'Mouse button to use. Defaults to left.',
    'renderer.skill.toolParam.browser/click/doubleClick': 'Whether to double-click.',
    'renderer.skill.toolParam.browser/click/modifiers': 'Modifier keys.',
    'renderer.skill.toolParam.browser/click/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/download/url': 'HTTP or HTTPS URL of the file to download.',
    'renderer.skill.toolParam.browser/download/path': 'Full destination path, including the filename.',
    'renderer.skill.toolParam.browser/dropHistory/startTime':
        'Start timestamp in Unix milliseconds. Deletes history after this time.',
    'renderer.skill.toolParam.browser/dropHistory/endTime':
        'End timestamp in Unix milliseconds. Deletes history before this time.',
    'renderer.skill.toolParam.browser/dropHistory/domains':
        'Domains to remove, such as ["google.com", "baidu.com"]. Matches each domain and its subdomains.',
    'renderer.skill.toolParam.browser/evaluate/expression':
        'JavaScript expression to evaluate on the page. Returns the serialized result.',
    'renderer.skill.toolParam.browser/evaluate/iframeRef':
        'Reference of the iframe in which to evaluate the expression, such as e3 or e3-e5. If omitted, uses the main page.',
    'renderer.skill.toolParam.browser/evaluate/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/explore/ref':
        'Element reference such as e3, or a nested reference such as e5-e3. Returns the full subtree for a collapsed iframe, footer, or deeply nested decorative region.',
    'renderer.skill.toolParam.browser/explore/snapshot':
        'Take a full page snapshot after expanding. Defaults to false, returning only the referenced subtree.',
    'renderer.skill.toolParam.browser/goForward/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/hover/target':
        'Element to hover over, specified by a reference such as e3 or a CSS selector.',
    'renderer.skill.toolParam.browser/hover/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/navigate/url': 'URL to open, such as https://www.baidu.com.',
    'renderer.skill.toolParam.browser/navigate/newTab': 'Open the URL in a new tab. Defaults to false.',
    'renderer.skill.toolParam.browser/navigate/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/pressKey/key': 'Key name, such as Enter, Tab, Escape, ArrowDown, a, or 1.',
    'renderer.skill.toolParam.browser/pressKey/modifiers': 'Modifier keys.',
    'renderer.skill.toolParam.browser/pressKey/iframeRef':
        'Reference of the focused iframe, such as e3 or e3-e5, to receive the key event.',
    'renderer.skill.toolParam.browser/pressKey/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/reload/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/screenshot/tabId':
        'ID of the tab to capture. Defaults to the active tab. If supplied, switches to that tab before capture.',
    'renderer.skill.toolParam.browser/scrollTo/ref':
        'Target element reference, such as e3. Use a nested reference such as e5-e3 for an element inside an iframe.',
    'renderer.skill.toolParam.browser/scrollTo/block': 'Vertical alignment. Defaults to nearest to minimize scrolling.',
    'renderer.skill.toolParam.browser/scrollTo/inline': 'Horizontal alignment. Defaults to nearest.',
    'renderer.skill.toolParam.browser/scrollTo/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/selectOption/target':
        'Reference or CSS selector for the select element, such as e3.',
    'renderer.skill.toolParam.browser/selectOption/values': 'List of option values to select.',
    'renderer.skill.toolParam.browser/selectOption/snapshot':
        'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/snapshot/mode':
        'Snapshot mode: full (default) includes the page with noisy or repetitive regions collapsed. diff returns only reference subtrees that changed since the last snapshot.',
    'renderer.skill.toolParam.browser/snapshot/viewportOnly':
        'Focus on the viewport. Offscreen subtrees without interactive descendants are collapsed into one-line summaries, which reduces snapshot size for long pages and lists.',
    'renderer.skill.toolParam.browser/snapshot/ref':
        'Return the full ARIA subtree for a reference such as e3 or e5-e3. Use this to inspect a region when a large snapshot is truncated.',
    'renderer.skill.toolParam.browser/tabs/action': 'Tab action: list, new, close, or switch.',
    'renderer.skill.toolParam.browser/tabs/tabId': 'Tab ID, required for close and switch.',
    'renderer.skill.toolParam.browser/tabs/url': 'URL to open when action is new.',
    'renderer.skill.toolParam.browser/tabs/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/trigger/action':
        "Action name from the snapshot's Browser Hints > Action Hints list.",
    'renderer.skill.toolParam.browser/trigger/args':
        'Action arguments keyed by the declared parameter names, for example { "keyword": "OpenHarmony" }.',
    'renderer.skill.toolParam.browser/trigger/tabId':
        'ID of the tab where the action should run. Switches to that tab first. Defaults to the active tab.',
    'renderer.skill.toolParam.browser/trigger/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/type/target':
        'Input element, specified by a reference such as e3 or a CSS selector.',
    'renderer.skill.toolParam.browser/type/text': 'Text to enter.',
    'renderer.skill.toolParam.browser/type/clearFirst': 'Clear existing content before typing. Defaults to true.',
    'renderer.skill.toolParam.browser/type/submit': 'Press Enter after typing. Defaults to false.',
    'renderer.skill.toolParam.browser/type/slowly':
        'Type character by character to trigger individual key events. Defaults to false, inserting the entire text at once.',
    'renderer.skill.toolParam.browser/type/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/uploadFile/target':
        'Reference such as e3 or e5-e3, or a CSS selector for the upload control. Can identify a file input, label, or button that opens the file picker.',
    'renderer.skill.toolParam.browser/uploadFile/filePath':
        'Single local file to upload. Accepts absolute paths, workspace-relative paths, and the ~/ prefix.',
    'renderer.skill.toolParam.browser/uploadFile/filePaths':
        'Local file paths to upload. The target input must support multiple files. A single file is also accepted.',
    'renderer.skill.toolParam.browser/uploadFile/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.browser/waitFor/text': 'Wait for this text to appear on the page.',
    'renderer.skill.toolParam.browser/waitFor/textGone': 'Wait for this text to disappear from the page.',
    'renderer.skill.toolParam.browser/waitFor/timeout': 'Timeout in seconds. Defaults to 3.',
    'renderer.skill.toolParam.browser/waitFor/iframeRef':
        'Iframe reference such as e3 or e3-e5 in which to check for the text.',
    'renderer.skill.toolParam.browser/waitFor/snapshot': 'Take a page snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/CreateSubTaskPool/commonPrompt':
        'Prompt shared by all subtasks, including the full task description, steps, and required output format.',
    'renderer.skill.toolParam.builtin/CreateSubTaskPool/taskItems':
        'Per-subtask prompts, such as file paths or names. Each prompt is appended to commonPrompt.',
    'renderer.skill.toolParam.builtin/CreateSubTaskPool/concurrency':
        'Maximum number of concurrent subtasks. Defaults to 3.',
    'renderer.skill.toolParam.builtin/CreateSubTaskPool/maxRetries': 'Maximum retries per subtask. Defaults to 5.',
    'renderer.skill.toolParam.builtin/appLifecycle/bundleName': 'Application bundleName returned by listApps.',
    'renderer.skill.toolParam.builtin/appLifecycle/action':
        'Lifecycle action: stop, restart, clear the cache, or clear all application data.',
    'renderer.skill.toolParam.builtin/appLifecycle/confirmDestructive':
        'Set to true to confirm clearData. This permanently deletes local application data, accounts, and settings.',
    'renderer.skill.toolParam.builtin/appLifecycle/relaunch':
        'Restart the application after clearCache or clearData. Defaults to true.',
    'renderer.skill.toolParam.builtin/appLifecycle/settleTime':
        'Time to wait for the application to settle after the action, in milliseconds. Defaults to 1000.',
    'renderer.skill.toolParam.builtin/appLifecycle/snapshot':
        'Take a new snapshot of the application after restarting. Defaults to false.',
    'renderer.skill.toolParam.builtin/appLifecycle/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/chooseFile/path':
        'Absolute path on the device to the file, directory, or save destination.',
    'renderer.skill.toolParam.builtin/chooseFile/mode':
        'Choose a file, choose a directory, or specify a filename for saving.',
    'renderer.skill.toolParam.builtin/chooseFile/maxScrolls':
        'Maximum number of downward scrolls when looking for a visible entry.',
    'renderer.skill.toolParam.builtin/chooseFile/snapshot':
        'Take a snapshot of all visible windows after confirming the selection. Defaults to true.',
    'renderer.skill.toolParam.builtin/chooseFile/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/click/x': 'X coordinate to click.',
    'renderer.skill.toolParam.builtin/click/y': 'Y coordinate to click.',
    'renderer.skill.toolParam.builtin/click/snapshot':
        'Take a snapshot of the interface after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/click/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/clickRef/snapshotId':
        'The snapshotId from the latest snapshot. It expires after the next successful snapshot.',
    'renderer.skill.toolParam.builtin/clickRef/ref': 'Element reference in that snapshot, such as e3.',
    'renderer.skill.toolParam.builtin/clickRef/position':
        'Click position. Use left-center when the send button is next to an options button on its right.',
    'renderer.skill.toolParam.builtin/clickRef/snapshot':
        'Take a snapshot of the same application after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/clickRef/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/doubleClick/x': 'X coordinate to double-click.',
    'renderer.skill.toolParam.builtin/doubleClick/y': 'Y coordinate to double-click.',
    'renderer.skill.toolParam.builtin/doubleClick/snapshot':
        'Take a snapshot of the interface after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/doubleClick/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/drag/fromX': 'Starting X coordinate of the drag.',
    'renderer.skill.toolParam.builtin/drag/fromY': 'Starting Y coordinate of the drag.',
    'renderer.skill.toolParam.builtin/drag/toX': 'Ending X coordinate of the drag.',
    'renderer.skill.toolParam.builtin/drag/toY': 'Ending Y coordinate of the drag.',
    'renderer.skill.toolParam.builtin/drag/speed': 'Drag speed in pixels per second. Defaults to 600.',
    'renderer.skill.toolParam.builtin/drag/snapshot':
        'Take a snapshot of the interface after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/drag/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/dropFixture/localPath': 'Path on the host to the file to drop.',
    'renderer.skill.toolParam.builtin/dropFixture/bundleName':
        "Target WebView application's bundleName. If omitted, detects the foreground application.",
    'renderer.skill.toolParam.builtin/dropFixture/x': 'X coordinate of the drop target in the WebView.',
    'renderer.skill.toolParam.builtin/dropFixture/y': 'Y coordinate of the drop target in the WebView.',
    'renderer.skill.toolParam.builtin/dropFixture/snapshot':
        'Take a snapshot of the target application after the drop. Defaults to true.',
    'renderer.skill.toolParam.builtin/dropFixture/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/findElement/role': 'Element role, such as button, textbox, listitem, or heading.',
    'renderer.skill.toolParam.builtin/findElement/name':
        'Element display name. Matches any case-insensitive substring.',
    'renderer.skill.toolParam.builtin/findElement/hint': 'Hint text of the element.',
    'renderer.skill.toolParam.builtin/findElement/state':
        'Filter by element state: disabled, enabled, checked, or selected.',
    'renderer.skill.toolParam.builtin/findElement/text':
        'Match a substring in a plain-text child node (- text: "..."), for example to find a list item by part of its title.',
    'renderer.skill.toolParam.builtin/findElement/ref': 'Match an element reference exactly, such as e5.',
    'renderer.skill.toolParam.builtin/findElement/limit': 'Maximum number of results. Defaults to 20.',
    'renderer.skill.toolParam.builtin/findElement/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/getDeviceInfo/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/getElementState/ref': 'Element reference from the latest snapshot, such as e5.',
    'renderer.skill.toolParam.builtin/getElementState/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/goBack/snapshot':
        'Take a snapshot of the interface after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/goBack/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/goForward/snapshot':
        'Take a snapshot of the interface after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/goForward/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/handlePermission/action':
        'Specify the permission action: inspect to view, allow to grant, allowOnce to grant once, or deny to refuse.',
    'renderer.skill.toolParam.builtin/handlePermission/snapshot':
        'Take a new snapshot after clicking. Defaults to true.',
    'renderer.skill.toolParam.builtin/handlePermission/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/hover/x': 'X coordinate to hover over.',
    'renderer.skill.toolParam.builtin/hover/y': 'Y coordinate to hover over.',
    'renderer.skill.toolParam.builtin/hover/bundleName':
        "Target WebView application's bundleName for the JavaScript injection fallback. If omitted, detects the foreground application.",
    'renderer.skill.toolParam.builtin/hover/duration': 'Hover duration in milliseconds. Defaults to 800.',
    'renderer.skill.toolParam.builtin/hover/snapshot': 'Take a snapshot of the interface after the action.',
    'renderer.skill.toolParam.builtin/hover/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/input/x': 'X coordinate of the input field.',
    'renderer.skill.toolParam.builtin/input/y': 'Y coordinate of the input field.',
    'renderer.skill.toolParam.builtin/input/text': 'Text to enter.',
    'renderer.skill.toolParam.builtin/input/mode': 'Input mode: append at the cursor, or replace the existing text.',
    'renderer.skill.toolParam.builtin/input/clearMode':
        'Clearing method for replace: dragSelect (default) uses bounds to select all text across one or more lines. backspace deletes up to maxClearChars on the device and does not require bounds.',
    'renderer.skill.toolParam.builtin/input/bounds':
        'Input bounds from snapshot or findElement. In replace mode with dragSelect, these locate the start and end of the text for selection.',
    'renderer.skill.toolParam.builtin/input/maxClearChars':
        'Maximum characters to remove with backspace, including the fallback when dragSelect has no bounds. Defaults to 256. Increase for longer text.',
    'renderer.skill.toolParam.builtin/input/snapshot':
        'Take a snapshot of the interface after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/input/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/installApp/hapPath': 'Absolute path to the local .hap installation package.',
    'renderer.skill.toolParam.builtin/installApp/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/listApps/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/listWindows/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/longClick/x': 'X coordinate to long-press.',
    'renderer.skill.toolParam.builtin/longClick/y': 'Y coordinate to long-press.',
    'renderer.skill.toolParam.builtin/longClick/snapshot':
        'Take a snapshot of the interface after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/longClick/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/openApp/bundleName': 'Application bundleName returned by listApps.',
    'renderer.skill.toolParam.builtin/openApp/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/pressKey/key':
        'Key name, such as Enter, Tab, Escape, Backspace, Delete, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Space, Home, Back, PageUp, PageDown, a–z, 0–9, F1–F12, Paste, Copy, Cut, or Refresh.',
    'renderer.skill.toolParam.builtin/pressKey/modifiers': 'Modifier keys, such as ["Ctrl"] or ["Ctrl", "Shift"].',
    'renderer.skill.toolParam.builtin/pressKey/snapshot':
        'Take a snapshot of the interface after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/pressKey/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/pullFile/remotePath': 'Source file path on the device.',
    'renderer.skill.toolParam.builtin/pullFile/localPath':
        'Local destination path. Relative paths are resolved to absolute paths.',
    'renderer.skill.toolParam.builtin/pullFile/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/pushFile/localPath': 'Absolute path to the local source file.',
    'renderer.skill.toolParam.builtin/pushFile/remotePath':
        'Destination path on the device, such as /data/local/tmp/xxx.',
    'renderer.skill.toolParam.builtin/pushFile/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/screenshot/region':
        'Optional crop region. If omitted, analyzes the full screenshot.',
    'renderer.skill.toolParam.builtin/screenshot/ocr': 'Use OCR to recognize text in the screenshot. Defaults to true.',
    'renderer.skill.toolParam.builtin/screenshot/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/scroll/direction':
        'Swipe direction: up reveals content below, down reveals content above, and left or right swipes horizontally.',
    'renderer.skill.toolParam.builtin/scroll/region':
        'Region for the drag gesture, such as an independently scrollable sidebar. If omitted, uses a full-screen dircFling, which may affect only the focused container.',
    'renderer.skill.toolParam.builtin/scroll/distance':
        'Scroll distance in pixels. Defaults to 60% of the container height or width. Applies to region or scrollByContainer. dircFling does not support exact distances.',
    'renderer.skill.toolParam.builtin/scroll/scrollByContainer':
        'Locate the scrollable region by role and name in a fresh snapshot. The tool reads the bounds automatically. If both scrollByContainer and region are supplied, scrollByContainer takes precedence.',
    'renderer.skill.toolParam.builtin/scroll/snapshot':
        'Take a snapshot of the interface after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/scroll/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/scrollInScrollable/targetRole': 'Target element role, such as button.',
    'renderer.skill.toolParam.builtin/scrollInScrollable/targetText':
        'Text to match in the target element, such as "09". If multiple columns match, use containerName or the X coordinate of the returned targetCenter to distinguish them.',
    'renderer.skill.toolParam.builtin/scrollInScrollable/bundleName':
        "Target application's bundleName for filtering windows in dumpLayout.",
    'renderer.skill.toolParam.builtin/scrollInScrollable/containerRole':
        'Scrollable container role. Defaults to genericContainer.',
    'renderer.skill.toolParam.builtin/scrollInScrollable/containerName': 'Optional container name for an exact match.',
    'renderer.skill.toolParam.builtin/scrollInScrollable/direction':
        "Scroll direction. If omitted, determines the direction from the target's position relative to the viewport.",
    'renderer.skill.toolParam.builtin/scrollInScrollable/maxScrolls':
        'Maximum number of scroll attempts. Defaults to 8.',
    'renderer.skill.toolParam.builtin/scrollInScrollable/scrollDistance':
        "Distance per swipe in pixels. Defaults to 50% of the container's visible height.",
    'renderer.skill.toolParam.builtin/scrollInScrollable/settleMs':
        'Time to wait for the interface to settle after each swipe, in milliseconds. Defaults to 300.',
    'renderer.skill.toolParam.builtin/scrollInScrollable/snapshot':
        'Take a snapshot after scrolling. Defaults to true.',
    'renderer.skill.toolParam.builtin/scrollInScrollable/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/scrollTo/targetRole':
        'Target element role, such as button, listitem, textbox, or heading.',
    'renderer.skill.toolParam.builtin/scrollTo/targetName': "Match part of the target element's display name or text.",
    'renderer.skill.toolParam.builtin/scrollTo/targetHint': 'Hint text of the target element.',
    'renderer.skill.toolParam.builtin/scrollTo/containerRole':
        'Role of the scrollable container. If omitted, uses a full-screen dircFling.',
    'renderer.skill.toolParam.builtin/scrollTo/containerName': 'Name of the scrollable container.',
    'renderer.skill.toolParam.builtin/scrollTo/direction':
        'Swipe direction. Defaults to up to reveal content below. Use down to search above.',
    'renderer.skill.toolParam.builtin/scrollTo/maxScrolls':
        'Maximum scroll attempts before treating the target as unreachable. Defaults to 5.',
    'renderer.skill.toolParam.builtin/scrollTo/scrollDistance': 'Distance per scroll in pixels. Defaults to 300.',
    'renderer.skill.toolParam.builtin/scrollTo/snapshot': 'Take a snapshot after scrolling. Defaults to true.',
    'renderer.skill.toolParam.builtin/scrollTo/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/selectOption/trigger':
        'Criteria for locating the control that opens the dropdown.',
    'renderer.skill.toolParam.builtin/selectOption/option': 'Text of the option to select.',
    'renderer.skill.toolParam.builtin/selectOption/bundleName':
        "Target application's bundleName. If omitted, includes all visible windows.",
    'renderer.skill.toolParam.builtin/selectOption/match': 'How to match the option text. Defaults to exact.',
    'renderer.skill.toolParam.builtin/selectOption/verify':
        'Verify that the option was selected after clicking. Defaults to true.',
    'renderer.skill.toolParam.builtin/selectOption/maxAttempts':
        'Maximum retries if the option cannot be found. Defaults to 2.',
    'renderer.skill.toolParam.builtin/selectOption/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/shell/command':
        'hdc shell command, such as "bm dump -a", "ls -l /data/local/tmp", or "hidumper -s 3301". The full command runs in the device shell and supports pipes, redirection, and quoting.',
    'renderer.skill.toolParam.builtin/shell/timeout':
        'Command timeout in milliseconds. Defaults to 15000. Increase for slow commands such as large file operations or batch queries.',
    'renderer.skill.toolParam.builtin/shell/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/snapshot/bundleName':
        'Take a snapshot of windows belonging to this bundleName. If omitted, includes all windows.',
    'renderer.skill.toolParam.builtin/snapshot/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/systemDialog/action':
        'Dialog action: inspect to detect the dialog, select to choose by option text or optionIndex, or dismiss to close it.',
    'renderer.skill.toolParam.builtin/systemDialog/option':
        'Option text to match in select mode. Partial matches are accepted.',
    'renderer.skill.toolParam.builtin/systemDialog/optionIndex':
        'Zero-based option index in select mode. Use either optionIndex or option.',
    'renderer.skill.toolParam.builtin/systemDialog/triggerX': 'X coordinate to trigger the dialog.',
    'renderer.skill.toolParam.builtin/systemDialog/triggerY': 'Y coordinate to trigger the dialog.',
    'renderer.skill.toolParam.builtin/systemDialog/settleTime':
        'Time to wait for the dialog to settle, in milliseconds. Defaults to 800.',
    'renderer.skill.toolParam.builtin/systemDialog/snapshot':
        'Take a new snapshot after the action. Defaults to false.',
    'renderer.skill.toolParam.builtin/systemDialog/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/uninstallApp/bundleName': 'Application bundleName returned by listApps.',
    'renderer.skill.toolParam.builtin/uninstallApp/confirmDestructive':
        'Set to true to confirm uninstallation. This permanently deletes the application and all its data.',
    'renderer.skill.toolParam.builtin/uninstallApp/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.builtin/waitFor/duration':
        'Fixed wait in milliseconds for compatibility mode. Cannot be combined with condition.',
    'renderer.skill.toolParam.builtin/waitFor/condition': 'Interface condition to poll for.',
    'renderer.skill.toolParam.builtin/waitFor/bundleName':
        'Application window to use when polling the accessibility tree.',
    'renderer.skill.toolParam.builtin/waitFor/timeout': 'Condition timeout in milliseconds. Defaults to 10000.',
    'renderer.skill.toolParam.builtin/waitFor/interval': 'Polling interval in milliseconds. Defaults to 500.',
    'renderer.skill.toolParam.builtin/waitFor/stableFor':
        'Time the condition must remain true, in milliseconds. Defaults to 300. snapshotChange returns immediately on the first change.',
    'renderer.skill.toolParam.builtin/waitFor/snapshot': 'Take a snapshot after a fixed wait. Defaults to false.',
    'renderer.skill.toolParam.builtin/waitFor/screenshotOnTimeout':
        'Attach OCR evidence from the last screen if the condition times out. Defaults to true.',
    'renderer.skill.toolParam.builtin/waitFor/deviceId':
        'Device ID returned by listDevices. If omitted, uses the first device with Connected status.',
    'renderer.skill.toolParam.calendar/addCalendarItem/subject': 'Event title.',
    'renderer.skill.toolParam.calendar/addCalendarItem/dateString': 'Date in YYYY-MM-DD format.',
    'renderer.skill.toolParam.calendar/addCalendarItem/startTime': 'Start time in 24-hour HH:MM format.',
    'renderer.skill.toolParam.calendar/addCalendarItem/endTime': 'End time in 24-hour HH:MM format.',
    'renderer.skill.toolParam.calendar/addCalendarItem/location': 'Location.',
    'renderer.skill.toolParam.calendar/addCalendarItem/isAllDay': 'Whether this is an all-day event.',
    'renderer.skill.toolParam.calendar/deleteCalendarItem/uid': 'Unique ID (uid) of the event to delete.',
    'renderer.skill.toolParam.calendar/editCalendarItem/itemId':
        'Unique ID (uid) of the event to edit, returned by getCalendarItems.',
    'renderer.skill.toolParam.calendar/editCalendarItem/subject': 'New event title.',
    'renderer.skill.toolParam.calendar/editCalendarItem/dateString': 'New date in YYYY-MM-DD format.',
    'renderer.skill.toolParam.calendar/editCalendarItem/startTime': 'New start time in 24-hour HH:MM format.',
    'renderer.skill.toolParam.calendar/editCalendarItem/endTime': 'New end time in 24-hour HH:MM format.',
    'renderer.skill.toolParam.calendar/editCalendarItem/location': 'New location.',
    'renderer.skill.toolParam.calendar/editCalendarItem/isAllDay': 'Whether this is an all-day event.',
    'renderer.skill.toolParam.calendar/getCalendarItems/dateString': 'Date in YYYY-MM-DD format.',
    'renderer.skill.toolParam.channelmgr/loginChannel/channelId':
        'Channel ID: weixin (WeChat), feishu (Feishu), whatsapp (WhatsApp), or zalouser (Zalo).',
    'renderer.skill.toolParam.channelmgr/loginChannel/accountId': 'Account ID. Defaults to "default".',
    'renderer.skill.toolParam.knowledgebase/addFilesToKnowledgeBase/provider_id':
        'ID of the provider that owns the knowledge base.',
    'renderer.skill.toolParam.knowledgebase/addFilesToKnowledgeBase/knowledge_base_id': 'Knowledge base ID.',
    'renderer.skill.toolParam.knowledgebase/addFilesToKnowledgeBase/paths': 'List of local file or directory paths.',
    'renderer.skill.toolParam.knowledgebase/askKnowledgeBase/provider_id':
        'ID of the provider that owns the knowledge base.',
    'renderer.skill.toolParam.knowledgebase/askKnowledgeBase/knowledge_base_id': 'Knowledge base ID.',
    'renderer.skill.toolParam.knowledgebase/askKnowledgeBase/question': 'Question to ask.',
    'renderer.skill.toolParam.knowledgebase/configureLibraryProvider/id': 'Provider ID, such as zhipu.',
    'renderer.skill.toolParam.knowledgebase/configureLibraryProvider/api_key': 'API key.',
    'renderer.skill.toolParam.knowledgebase/configureLibraryProvider/enabled': 'Whether to enable the provider.',
    'renderer.skill.toolParam.knowledgebase/createKnowledgeBase/provider_id': 'Provider ID, such as zhipu.',
    'renderer.skill.toolParam.knowledgebase/createKnowledgeBase/name': 'Knowledge base name.',
    'renderer.skill.toolParam.knowledgebase/createKnowledgeBase/description': 'Knowledge base description.',
    'renderer.skill.toolParam.knowledgebase/deleteKnowledgeBase/provider_id': 'Provider ID.',
    'renderer.skill.toolParam.knowledgebase/deleteKnowledgeBase/knowledge_base_id': 'Knowledge base ID.',
    'renderer.skill.toolParam.knowledgebase/listKnowledgeBases/provider_id':
        'Optional provider ID. If omitted, lists knowledge bases from all enabled providers.',
    'renderer.skill.toolParam.knowledgebase/retrieveFromKnowledgeBase/provider_id':
        'ID of the provider that owns the knowledge base.',
    'renderer.skill.toolParam.knowledgebase/retrieveFromKnowledgeBase/knowledge_base_id': 'Knowledge base ID.',
    'renderer.skill.toolParam.knowledgebase/retrieveFromKnowledgeBase/query': 'Query to search for.',
    'renderer.skill.toolParam.knowledgebase/retrieveFromKnowledgeBase/top_k':
        'Number of results to return. Defaults to 5.',
    'renderer.skill.toolParam.knowledgebase/toggleLibraryProvider/id': 'Provider ID.',
    'renderer.skill.toolParam.knowledgebase/toggleLibraryProvider/enabled': 'Whether to enable it.',
    'renderer.skill.toolParam.mailbox/addMailAccount/email': 'Email address, such as user@qq.com.',
    'renderer.skill.toolParam.mailbox/addMailAccount/password':
        'Mailbox password or authorization code. Required and cannot be empty.',
    'renderer.skill.toolParam.mailbox/addMailAccount/protocol':
        'Incoming mail protocol: imap or pop3. Ask the user which to use.',
    'renderer.skill.toolParam.mailbox/addMailAccount/name':
        'Optional account display name. Defaults to the email address.',
    'renderer.skill.toolParam.mailbox/addMailAccount/authUsername':
        'Optional IMAP/POP3 authentication username for providers that use a login other than the email address. Huawei Mail uses a name-based prefix and an eight-digit employee ID, for example zhangsan00123456.',
    'renderer.skill.toolParam.mailbox/addMailAccount/imapHost':
        'IMAP server address. Required for imap accounts when the provider has no preset.',
    'renderer.skill.toolParam.mailbox/addMailAccount/imapPort':
        'IMAP server port. Defaults to 993 with TLS, or 143 without TLS.',
    'renderer.skill.toolParam.mailbox/addMailAccount/imapTls': 'Use TLS for IMAP. Defaults to true.',
    'renderer.skill.toolParam.mailbox/addMailAccount/pop3Host':
        'POP3 server address. Required for pop3 accounts when the provider has no preset.',
    'renderer.skill.toolParam.mailbox/addMailAccount/pop3Port':
        'POP3 server port. Defaults to 995 with TLS, or 110 without TLS.',
    'renderer.skill.toolParam.mailbox/addMailAccount/pop3Tls': 'Use TLS for POP3. Defaults to true.',
    'renderer.skill.toolParam.mailbox/addMailAccount/smtpHost':
        'SMTP server address. Required when the provider has no preset.',
    'renderer.skill.toolParam.mailbox/addMailAccount/smtpPort':
        'SMTP server port. Defaults to 465 with TLS, or 25 without TLS.',
    'renderer.skill.toolParam.mailbox/addMailAccount/smtpTls': 'Use TLS for SMTP. Defaults to true.',
    'renderer.skill.toolParam.mailbox/deleteEmail/uid': 'Unique message ID (uid).',
    'renderer.skill.toolParam.mailbox/getEmailContent/uid': 'Message uid returned by getEmailList or searchEmails.',
    'renderer.skill.toolParam.mailbox/getEmailList/offset': 'Starting offset. Defaults to 0.',
    'renderer.skill.toolParam.mailbox/getEmailList/limit': 'Maximum number of messages to return. Defaults to 20.',
    'renderer.skill.toolParam.mailbox/markEmailReadStatus/uid': 'Unique message ID (uid).',
    'renderer.skill.toolParam.mailbox/markEmailReadStatus/read':
        'Set to true to mark as read, or false to mark as unread.',
    'renderer.skill.toolParam.mailbox/removeMailAccount/email': 'Email address of the account to remove.',
    'renderer.skill.toolParam.mailbox/replyEmail/uid': 'Unique ID (uid) of the message to reply to.',
    'renderer.skill.toolParam.mailbox/replyEmail/content': 'Reply body.',
    'renderer.skill.toolParam.mailbox/replyEmail/replyAll': 'Reply to all recipients. Defaults to false.',
    'renderer.skill.toolParam.mailbox/saveDraft/uid':
        'UID of an existing draft from the Drafts folder. If supplied, updates that draft. If omitted, creates a draft.',
    'renderer.skill.toolParam.mailbox/saveDraft/to': 'Recipients. May be omitted when saving a draft.',
    'renderer.skill.toolParam.mailbox/saveDraft/cc': 'Cc recipients. May be omitted when saving a draft.',
    'renderer.skill.toolParam.mailbox/saveDraft/bcc': 'Bcc recipients. May be omitted when saving a draft.',
    'renderer.skill.toolParam.mailbox/saveDraft/subject': 'Subject. May be omitted when saving a draft.',
    'renderer.skill.toolParam.mailbox/saveDraft/content': 'Message body. May be omitted when saving a draft.',
    'renderer.skill.toolParam.mailbox/saveDraft/attachments':
        'Attachment paths. Each must be an absolute path to a local file.',
    'renderer.skill.toolParam.mailbox/searchEmails/subject': 'Match part of the subject.',
    'renderer.skill.toolParam.mailbox/searchEmails/from': "Match part of the sender's name or email address.",
    'renderer.skill.toolParam.mailbox/searchEmails/to': "Match part of a recipient's name or email address.",
    'renderer.skill.toolParam.mailbox/searchEmails/body': 'Match part of the message body.',
    'renderer.skill.toolParam.mailbox/searchEmails/general':
        'Search for a keyword across the subject, sender, and body. Use on its own instead of the subject, from, or body filters.',
    'renderer.skill.toolParam.mailbox/searchEmails/dateFrom': 'Inclusive start date in YYYY-MM-DD format.',
    'renderer.skill.toolParam.mailbox/searchEmails/dateTo': 'Inclusive end date in YYYY-MM-DD format.',
    'renderer.skill.toolParam.mailbox/searchEmails/unread':
        'Read status: true for unread only, false for read only. Omit to include both.',
    'renderer.skill.toolParam.mailbox/searchEmails/starred':
        'Star status: true for starred only, false for unstarred only. Omit to include both.',
    'renderer.skill.toolParam.mailbox/searchEmails/attachmentName': 'Match part of an attachment filename.',
    'renderer.skill.toolParam.mailbox/searchEmails/limit': 'Maximum number of messages to return. Defaults to 50.',
    'renderer.skill.toolParam.mailbox/searchEmails/offset': 'Number of initial results to skip.',
    'renderer.skill.toolParam.mailbox/sendEmail/to': 'Recipients.',
    'renderer.skill.toolParam.mailbox/sendEmail/cc': 'Cc recipients.',
    'renderer.skill.toolParam.mailbox/sendEmail/bcc': 'Bcc recipients.',
    'renderer.skill.toolParam.mailbox/sendEmail/subject': 'Message subject.',
    'renderer.skill.toolParam.mailbox/sendEmail/content': 'Message body.',
    'renderer.skill.toolParam.mailbox/sendEmail/attachments':
        'Attachment paths. Each must be an absolute path to a local file.',
    'renderer.skill.toolParam.mailbox/starEmail/uid': 'Message UID.',
    'renderer.skill.toolParam.mailbox/starEmail/starred':
        'Set to true to star the message, or false to remove the star.',
    'renderer.skill.toolParam.mailbox/switchMailAccount/email': 'Email address of the account to switch to.',
    'renderer.skill.toolParam.notes/createNote/title': 'Note title',
    'renderer.skill.toolParam.notes/createNote/content': 'Note content in HTML format',
    'renderer.skill.toolParam.notes/createNote/tags': 'List of tags',
    'renderer.skill.toolParam.notes/createNote/isPinned': 'Whether to pin the note',
    'renderer.skill.toolParam.notes/deleteNotes/noteIds':
        'IDs of the notes to delete. Supports deleting multiple notes at once.',
    'renderer.skill.toolParam.notes/editNote/noteId': 'ID of the note to edit.',
    'renderer.skill.toolParam.notes/editNote/title': 'New title.',
    'renderer.skill.toolParam.notes/editNote/content': 'New content in HTML format.',
    'renderer.skill.toolParam.notes/editNote/tags': 'New list of tags.',
    'renderer.skill.toolParam.notes/editNote/isPinned': 'Whether to pin the note',
    'renderer.skill.toolParam.notes/listNotes/searchQuery': 'Keyword to match in note titles.',
    'renderer.skill.toolParam.notes/listNotes/tagFilter': 'Filter by tag name.',
    'renderer.skill.toolParam.notes/listNotes/startDate': 'Start date in YYYY-MM-DD format.',
    'renderer.skill.toolParam.notes/listNotes/endDate': 'End date in YYYY-MM-DD format.',
    'renderer.skill.toolParam.notes/listNotes/sortBy': 'Sort order.',
    'renderer.skill.toolParam.notes/readNote/noteId': 'ID of the note to read.',
    'renderer.skill.toolParam.search/configureSearchTool/channel':
        'Search provider ID (tavily, brave, bocha, exa, deepseek, or doubao) for API keys. Use defaultWebSearch or defaultAcademicSearch to select a default provider, or webSearchEnabled or academicSearchEnabled to toggle search.',
    'renderer.skill.toolParam.search/configureSearchTool/api_key': 'API key for a search provider that requires one.',
    'renderer.skill.toolParam.search/configureSearchTool/value':
        'Provider ID when setting a default, or the string "true" or "false" when toggling search.',
    'renderer.skill.toolParam.search/toggleSearchTool/id': 'ID of the search tool to enable or disable.',
    'renderer.skill.toolParam.search/toggleSearchTool/enabled':
        'Set to true to enable the tool, or false to disable it.',
    'renderer.skill.toolParam.todomgr/addGlobalTodo/title': 'Short task title shown in the list.',
    'renderer.skill.toolParam.todomgr/addGlobalTodo/content':
        'Detailed instructions sent to the agent for execution. Specify the required work in content, including any file or command operations.',
    'renderer.skill.toolParam.todomgr/addGlobalTodo/priority': 'Priority. Reserved for future use.',
    'renderer.skill.toolParam.todomgr/addGlobalTodo/category': 'Category tag. Reserved for future use.',
    'renderer.skill.toolParam.todomgr/addGlobalTodo/trigger':
        'Trigger type: event, scheduled (one-time), or cron (recurring). For scheduled tasks, triggerAt must be an absolute UTC time and timezone is for display. For cron, use recurrence and a local time. Call getCurrentTime before creating either type. Use the system time zone unless the user specifies one, and omit timezone to let the runtime fill it in. Hourly intervals count elapsed hours from the UTC anchorAt. For day, week, month, or year intervals, set time and the applicable weekday, date, or month. Omit trigger for manual execution.',
    'renderer.skill.toolParam.todomgr/addGlobalTodo/deliver':
        "Destination for the task's final reply. When specified, sends the reply to the channel contact. Otherwise, tasks created from a channel inherit the current conversation.",
    'renderer.skill.toolParam.todomgr/addGlobalTodo/workspace':
        'Absolute workspace path for the triggered task. If omitted, uses the default workspace.',
    'renderer.skill.toolParam.todomgr/addGlobalTodo/model':
        'Chat model alias for the triggered task. If omitted, uses the global default at execution time.',
    'renderer.skill.toolParam.todomgr/addGlobalTodo/reasoningEffort':
        "Reasoning effort. Omit or use an empty string for the selected model's default.",
    'renderer.skill.toolParam.todomgr/deleteGlobalTodo/id': 'Task ID.',
    'renderer.skill.toolParam.todomgr/listGlobalTodos/enabled': 'Filter by status: enabled, disabled, or all.',
    'renderer.skill.toolParam.todomgr/listGlobalTodos/category': 'Filter by category.',
    'renderer.skill.toolParam.todomgr/listGlobalTodos/priority': 'Filter by priority.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/id': 'Task ID.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/title': 'New task title.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/content':
        'New task instructions sent to the agent for execution.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/enabled':
        'Set to true to enable automatic triggering, or false to disable it.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/priority': 'New priority.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/category': 'New category tag.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/trigger': 'New trigger configuration.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/removeTrigger': 'Set to true to remove the current trigger.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/deliver':
        "New destination for the task's final reply. The reply is sent to the specified channel contact.",
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/removeDeliver':
        'Set to true to remove the current reply destination.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/workspace':
        'New absolute workspace path for the triggered task.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/removeWorkspace':
        'Set to true to remove the workspace override and use the default workspace.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/model':
        'New chat model alias. Omit to keep the current setting.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/removeModel':
        'Set to true to remove the model override and use the global default.',
    'renderer.skill.toolParam.todomgr/updateGlobalTodo/reasoningEffort':
        "New reasoning effort. Use an empty string for the selected model's default.",
    'renderer.skill.toolParam.workflowMgr/RunWorkflow/reference':
        'Exact workflow reference: the current task reference, or the name or ID of a saved or built-in definition.',
    'renderer.skill.toolParam.workflowMgr/RunWorkflow/input':
        "Input object for this run. Must conform to the target definition's inputSchema.",
    'renderer.skill.toolParam.workflowMgr/StopWorkflow/runId': 'Stable workflow run ID returned by RunWorkflow.',
    'renderer.skill.toolDescription.builtin/CreateSubTaskPool':
        'Run similar subtasks concurrently with automatic retries and progress tracking.',
    'renderer.skill.toolDescription.browser/navigate': 'Open a URL in the current browser tab or a new tab.',
    'renderer.skill.toolDescription.browser/snapshot':
        'Read the current page as a YAML accessibility tree. Use element references for subsequent actions and expand collapsed sections with explore.',
    'renderer.skill.toolDescription.browser/explore': 'Expand a collapsed section of the page snapshot.',
    'renderer.skill.toolDescription.browser/click': 'Click the specified element on the page.',
    'renderer.skill.toolDescription.browser/type': 'Enter text into a page element.',
    'renderer.skill.toolDescription.browser/uploadFile':
        'Upload local files through a file input identified by its snapshot reference.',
    'renderer.skill.toolDescription.browser/hover': 'Move the pointer over an element.',
    'renderer.skill.toolDescription.browser/pressKey': 'Send a key or keyboard shortcut to the page.',
    'renderer.skill.toolDescription.browser/selectOption': 'Select an option in a drop-down menu.',
    'renderer.skill.toolDescription.browser/scrollTo': 'Scroll the page to the specified target.',
    'renderer.skill.toolDescription.browser/goBack': 'Return to the previous page in browser history.',
    'renderer.skill.toolDescription.browser/goForward': 'Go forward in browser history.',
    'renderer.skill.toolDescription.browser/reload': 'Reload the current page.',
    'renderer.skill.toolDescription.browser/evaluate': 'Evaluate JavaScript on the current page.',
    'renderer.skill.toolDescription.browser/trigger':
        'Run a plugin-provided Action Hint registered for the current page.',
    'renderer.skill.toolDescription.browser/tabs': 'List, open, select, or close browser tabs.',
    'renderer.skill.toolDescription.browser/screenshot':
        'Save a PNG of the current viewport to the task artifacts and return its path.',
    'renderer.skill.toolDescription.browser/download':
        'Download a URL to a local file using the browser session and its login cookies.',
    'renderer.skill.toolDescription.browser/waitFor': 'Wait for a page condition to be met.',
    'renderer.skill.toolDescription.browser/dropHistory':
        'Delete browser history matching a time range, domain, or both.',
    'renderer.skill.toolDescription.notes/createNote': 'Create a note with a title, content, tags, and pin status.',
    'renderer.skill.toolDescription.notes/editNote': 'Update the specified fields of an existing note.',
    'renderer.skill.toolDescription.notes/readNote': 'Read the full contents of a note.',
    'renderer.skill.toolDescription.notes/listNotes': 'List notes and their summaries.',
    'renderer.skill.toolDescription.notes/listTags': 'List the available note tags.',
    'renderer.skill.toolDescription.notes/deleteNotes': 'Delete the selected notes.',
    'renderer.skill.toolDescription.search/configureSearchTool':
        'Configure provider API keys and default search engines.',
    'renderer.skill.toolDescription.search/listSearchTools':
        'List the available search providers and their configuration status.',
    'renderer.skill.toolDescription.search/toggleSearchTool': 'Select or reset the default search engine.',
    'renderer.skill.toolDescription.mailbox/addMailAccount': 'Add an email account.',
    'renderer.skill.toolDescription.mailbox/listMailAccounts': 'List configured email accounts.',
    'renderer.skill.toolDescription.mailbox/removeMailAccount': 'Remove an email account.',
    'renderer.skill.toolDescription.mailbox/switchMailAccount': 'Select the active email account.',
    'renderer.skill.toolDescription.mailbox/getEmailList': 'List messages in a mailbox folder.',
    'renderer.skill.toolDescription.mailbox/getEmailContent': 'Read the contents of an email.',
    'renderer.skill.toolDescription.mailbox/searchEmails': 'Search the mailbox for matching messages.',
    'renderer.skill.toolDescription.mailbox/sendEmail': 'Compose and send an email.',
    'renderer.skill.toolDescription.mailbox/saveDraft': 'Save a message in the drafts folder.',
    'renderer.skill.toolDescription.mailbox/replyEmail': 'Reply to an existing email.',
    'renderer.skill.toolDescription.mailbox/markEmailReadStatus': 'Mark messages as read or unread.',
    'renderer.skill.toolDescription.mailbox/starEmail': 'Set or clear the star on a message.',
    'renderer.skill.toolDescription.mailbox/deleteEmail': 'Delete email messages.',
    'renderer.skill.toolDescription.mailbox/getMailSyncStatus': 'Check the mailbox synchronization status.',
    'renderer.skill.toolDescription.calendar/getCalendarItems': 'List calendar events in a date range.',
    'renderer.skill.toolDescription.calendar/addCalendarItem': 'Create a calendar event or meeting.',
    'renderer.skill.toolDescription.calendar/deleteCalendarItem': 'Delete a calendar event.',
    'renderer.skill.toolDescription.calendar/editCalendarItem': 'Update an existing calendar event.',
    'renderer.skill.toolDescription.knowledgebase/listKnowledgeBases':
        'List knowledge bases with their IDs, descriptions, and document counts.',
    'renderer.skill.toolDescription.knowledgebase/retrieveFromKnowledgeBase':
        'Retrieve relevant passages ranked by similarity.',
    'renderer.skill.toolDescription.knowledgebase/askKnowledgeBase':
        'Answer a question using content from a knowledge base.',
    'renderer.skill.toolDescription.knowledgebase/addFilesToKnowledgeBase':
        'Add supported files from a file or directory to a knowledge base.',
    'renderer.skill.toolDescription.knowledgebase/listLibraryProviders': 'List configured knowledge base providers.',
    'renderer.skill.toolDescription.knowledgebase/configureLibraryProvider': 'Configure a knowledge base provider.',
    'renderer.skill.toolDescription.knowledgebase/toggleLibraryProvider': 'Enable or disable a provider.',
    'renderer.skill.toolDescription.knowledgebase/createKnowledgeBase': 'Create a knowledge base.',
    'renderer.skill.toolDescription.knowledgebase/deleteKnowledgeBase': 'Delete a knowledge base.',
    'renderer.skill.toolDescription.appmgr/installApp': 'Install an OpenDesk app from a local ZIP file.',
    'renderer.skill.toolDescription.appmgr/listApps': 'List installed and built-in OpenDesk apps.',
    'renderer.skill.toolDescription.appmgr/getAppInfo': 'Inspect an app and its available versions.',
    'renderer.skill.toolDescription.todomgr/addGlobalTodo': 'Create a global to-do item.',
    'renderer.skill.toolDescription.todomgr/updateGlobalTodo': 'Update a global to-do item.',
    'renderer.skill.toolDescription.todomgr/listGlobalTodoDeliverTargets':
        'List available delivery targets for scheduled tasks.',
    'renderer.skill.toolDescription.todomgr/listGlobalTodos': 'List global to-do items.',
    'renderer.skill.toolDescription.todomgr/deleteGlobalTodo': 'Delete a global to-do item.',
    'renderer.skill.toolDescription.todomgr/getSupportedEvents': 'List supported scheduling events.',
    'renderer.skill.toolDescription.workflowMgr/AuthorWorkflow': 'Create or edit a reusable JavaScript workflow.',
    'renderer.skill.toolDescription.workflowMgr/ListWorkflows': 'List saved workflows.',
    'renderer.skill.toolDescription.workflowMgr/RunWorkflow': 'Start a workflow with the supplied inputs.',
    'renderer.skill.toolDescription.workflowMgr/StopWorkflow': 'Stop a running workflow.',
    'renderer.skill.toolDescription.channelmgr/loginChannel': 'Sign in to a channel.',
    'renderer.skill.toolDescription.channelmgr/createFeishuBot': 'Create a Feishu bot.',
    'renderer.skill.toolDescription.builtin/listDevices': 'List available HarmonyOS devices.',
    'renderer.skill.toolDescription.builtin/listApps': 'List apps on the device.',
    'renderer.skill.toolDescription.builtin/openApp': 'Launch an app by its bundle name.',
    'renderer.skill.toolDescription.builtin/appLifecycle': 'Manage the lifecycle of a device app.',
    'renderer.skill.toolDescription.builtin/listWindows': 'List open device windows.',
    'renderer.skill.toolDescription.builtin/snapshot': 'Inspect the UI hierarchy and element references.',
    'renderer.skill.toolDescription.builtin/clickRef': 'Tap an element by its snapshot reference.',
    'renderer.skill.toolDescription.builtin/selectOption': 'Select an option from a list.',
    'renderer.skill.toolDescription.builtin/handlePermission': 'Respond to a permission dialog.',
    'renderer.skill.toolDescription.builtin/click': 'Tap a point on the screen.',
    'renderer.skill.toolDescription.builtin/doubleClick': 'Double-tap a point on the screen.',
    'renderer.skill.toolDescription.builtin/drag': 'Drag between two screen positions.',
    'renderer.skill.toolDescription.builtin/longClick': 'Touch and hold a point on the screen.',
    'renderer.skill.toolDescription.builtin/scroll': 'Scroll the current view.',
    'renderer.skill.toolDescription.builtin/scrollTo': 'Scroll to a target element.',
    'renderer.skill.toolDescription.builtin/scrollInScrollable': 'Scroll inside a specific container.',
    'renderer.skill.toolDescription.builtin/input': 'Enter text in the focused field.',
    'renderer.skill.toolDescription.builtin/chooseFile': 'Select a file in the device file picker.',
    'renderer.skill.toolDescription.builtin/dropFixture': 'Drop a test fixture onto the target.',
    'renderer.skill.toolDescription.builtin/goBack': 'Navigate back.',
    'renderer.skill.toolDescription.builtin/goForward': 'Navigate forward.',
    'renderer.skill.toolDescription.builtin/pressKey': 'Send a key or key combination.',
    'renderer.skill.toolDescription.builtin/waitFor': 'Wait for the specified UI state.',
    'renderer.skill.toolDescription.builtin/screenshot': 'Capture the device screen.',
    'renderer.skill.toolDescription.builtin/visualAssert': 'Check whether the screen matches a visual expectation.',
    'renderer.skill.toolDescription.builtin/hover': 'Move the pointer over a target.',
    'renderer.skill.toolDescription.builtin/findElement': 'Find a UI element matching the given criteria.',
    'renderer.skill.toolDescription.builtin/getElementState': 'Read the state of a UI element.',
    'renderer.skill.toolDescription.builtin/systemDialog': 'Interact with a system dialog.',
    'renderer.skill.toolDescription.builtin/shell': 'Run a shell command on the device.',
    'renderer.skill.toolDescription.builtin/getDeviceInfo': 'Read device information.',
    'renderer.skill.toolDescription.builtin/pushFile': 'Copy a file to the device.',
    'renderer.skill.toolDescription.builtin/pullFile': 'Copy a file from the device.',
    'renderer.skill.toolDescription.builtin/installApp': 'Install an app on the device.',
    'renderer.skill.toolDescription.builtin/uninstallApp': 'Uninstall an app from the device.',
    'renderer.skill.builtinDescription.skillmgr/find-skills':
        'Find skills by describing a task or entering keywords. Search built-in and installed skills, SkillHub, Xiaping, GitHub, and ClawHub, then install a recommended skill in one click.',
    'renderer.skill.builtinDescription.soul/manage-souls': 'View, create, edit, delete, and switch agent personas.',
    'renderer.skill.builtinDescription.skillmgr/manage-skills': 'Add, remove, list, and refresh skills.',
    'renderer.skill.builtinDescription.appmgr/appmgr-appguide':
        'Develop OpenDesk apps using the AppSDK and existing UI design conventions.',
    'renderer.skill.builtinDescription.builtin/pool':
        'Run groups of similar subtasks concurrently with retries and progress tracking.',
    'renderer.skill.builtinDescription.builtin/use-harmony':
        'Manage HarmonyOS apps and interact with device screens using hdc.',
    'renderer.skill.builtinDescription.builtin/analysis-result-visualizer':
        'Present complex analysis, processes, or relationships as Mermaid or SVG diagrams.',
    'renderer.skill.builtinDescription.workflowMgr/workflow':
        'Create, find, run, and stop reusable JavaScript workflows.',
    'renderer.skill.builtinDescription.workflowMgr/deep-research':
        'Research a topic by breaking down questions, reviewing sources, and citing findings.',
    'renderer.skill.builtinDescription.slides/automate-presentation':
        'Create, inspect, and edit presentations with the native presentation tools.',
    'renderer.skill.report.reason.misconfigured': 'Misconfigured',
    'renderer.skill.report.reasonHint.misconfigured': 'Required environment configuration is missing.',
    'renderer.skill.report.reason.dependency_runtime': 'Dependency or runtime problem',
    'renderer.skill.report.reasonHint.dependency_runtime': 'A required library, command, or runtime is unavailable.',
    'renderer.skill.report.reason.input_data': 'Input data problem',
    'renderer.skill.report.reasonHint.input_data': 'Test inputs or fixtures did not match expectations.',
    'renderer.skill.report.reason.external_service': 'External service problem',
    'renderer.skill.report.reasonHint.external_service': 'An external network or model service was unavailable.',
    'renderer.skill.report.reason.skill_implementation': 'Skill implementation problem',
    'renderer.skill.report.reasonHint.skill_implementation':
        'Prerequisites were met, but the skill implementation failed.',
    'renderer.skill.report.reason.uncategorized': 'Uncategorized',
    'renderer.skill.report.reasonHint.uncategorized': 'This failure has not been categorized.',
    'renderer.skill.report.noData': 'No data',
    'renderer.skill.report.allSelected': 'All selected skills are included',
    'renderer.skill.report.selected': 'Selected skills: ${count}',
    'renderer.skill.report.notRunSkill': 'Skills with unrun tests (${count})',
    'renderer.skill.report.excluded': 'Skills excluded for lack of test information (${count})',
    'renderer.skill.report.selectedSeparator': ', ',
    'renderer.skill.report.resultDist': 'Test result distribution',
    'renderer.skill.report.chartTotal': '${count} total',
    'renderer.skill.report.rate': 'Pass rate',
    'renderer.skill.report.pass': 'Passed',
    'renderer.skill.report.fail': 'Failed',
    'renderer.skill.report.failureDist': 'Failure reasons',
    'renderer.skill.report.failedCases': 'Failed tests',
    'renderer.skill.report.noReason': 'No description for this category.',
    'renderer.skill.report.skippedOnly': '${skipped} skipped',
    'renderer.skill.report.skippedPending': '${skipped} skipped / ${pending} not run',
    'renderer.skill.report.noneSkipped': 'No skipped or unrun tests',
    'renderer.skill.report.subtitle':
        'Selected skills (${selected}) include ${run} with run results and ${unrun} with unrun tests. Skipped and unrun tests are excluded.',
    'renderer.skill.report.selection': 'Skills with run results',
    'renderer.skill.report.tests': 'Tests run',
    'renderer.skill.report.overall': 'Overall pass rate',
    'renderer.skill.report.passedFailed': '${passed} passed / ${failed} failed',
    'renderer.skill.report.bands': 'Pass rate bands',
    'renderer.skill.report.bandHint': 'Only bands with matching skills are shown, with up to three names per band',
    'renderer.skill.report.bandRate': 'Pass rate ${label}',
    'renderer.skill.report.noRuns': 'No test runs',
    'renderer.skill.report.summary': 'Overall test summary',
    'renderer.skill.builtinDescription.browser/manage-browser':
        'Manage the embedded browser, including its browsing history.',
    'renderer.skill.builtinDescription.browser/use-browser':
        'Use the embedded browser to navigate, interact with pages, extract content, and manage tabs.',
    'renderer.skill.builtinDescription.calendar/calendar':
        'View, create, edit, and delete calendar events and meetings.',
    'renderer.skill.builtinDescription.devicemgr/manage-devices':
        'Manage device nodes, their online status, pairing, and remote commands.',
    'renderer.skill.builtinDescription.mailbox/manage-mailbox': 'Add, display, switch, and remove email accounts.',
    'renderer.skill.builtinDescription.mailbox/operate-mailbox':
        'Search, read, send, and organize email, including replies and drafts.',
    'renderer.skill.builtinDescription.knowledgebase/manage-knowledgebase':
        'Configure knowledge base providers and create or delete knowledge bases.',
    'renderer.skill.builtinDescription.knowledgebase/operate-knowledgebase':
        'List and search knowledge bases, answer questions, and add files.',
    'renderer.skill.builtinDescription.channelmgr/manage-channels':
        'Install and configure messaging channels and check their connection status.',
    'renderer.skill.builtinDescription.pluginmgr/manage-plugins':
        'Develop, validate, install, enable, disable, and remove OpenDesk plugins.',
    'renderer.skill.builtinDescription.search/manage-search-tools':
        'Configure API keys and enable or disable search tools.',
    'renderer.skill.builtinDescription.appmgr/manage-apps': 'Install and list OpenDesk apps and inspect app versions.',
    'renderer.skill.builtinDescription.notes/manage-notes':
        'Create, edit, read, and search notes, manage tags, and restore deleted notes.',
    'renderer.skill.builtinDescription.mcpmgr/manage-mcp': 'Install, remove, and inspect MCP servers.',
    'renderer.skill.builtinDescription.todomgr/manage-global-todos': 'Manage your global to-do list.',
    'renderer.skill.builtinDescription.adminconsole/admin':
        'Review OpenDesk feedback, inspect details, and download attachments.',
    'renderer.skill.duplicate.title': 'Skill already installed',
    'renderer.skill.duplicate.message': 'The skill “${name}” is already installed. Choose how to proceed.',
    'renderer.skill.duplicate.name': 'New skill name',
    'renderer.skill.duplicate.cancel': 'Cancel',
    'renderer.skill.duplicate.close': 'Close',
    'renderer.skill.duplicate.rename': 'Install with a new name',
    'renderer.skill.duplicate.overwrite': 'Overwrite',
    'renderer.skill.analyze.noRunnableCases': 'The selected skills have no runnable test cases.',
    'skill.install.denied': 'A plugin blocked this Skill installation.',
    'skill.install.failed': 'Skill installation failed.',
    'app.name': 'Skills',
    'tui.registry.choose': 'Choose a skill source',
    'tui.registry.none': 'No skill sources available; press Enter to go back',

    // ========== 通用 ==========
    'renderer.skill.common.install': 'Install',
    'renderer.skill.common.installing': 'Installing',
    'renderer.skill.common.installingDots': 'Installing…',
    'renderer.skill.common.cancel': 'Cancel',
    'renderer.skill.common.delete': 'Delete',
    'renderer.skill.common.close': 'Close',
    'renderer.skill.common.done': 'Done',
    'renderer.skill.common.save': 'Save',
    'renderer.skill.common.saving': 'Saving…',
    'renderer.skill.common.confirm': 'Confirm',
    'renderer.skill.common.search': 'Search',
    'renderer.skill.common.clearSearch': 'Clear search',
    'renderer.skill.common.loading': 'Loading...',
    'renderer.skill.common.loadingMore': 'Load more...',
    'renderer.skill.common.unknownError': 'Unknown error',
    'renderer.skill.common.apiUnavailable': 'API unavailable',
    'renderer.skill.common.enabled': 'Enabled',
    'renderer.skill.common.disabled': 'Disabled',
    'renderer.skill.common.enable': 'Enable',
    'renderer.skill.common.disable': 'Disable',
    'renderer.skill.common.refresh': 'Refresh',

    // ========== Renderer：骨架 / 标签页 ==========
    'renderer.skill.tab.installed': 'Installed',
    'renderer.skill.tab.external': 'External',
    'renderer.skill.tab.builtin': 'Built-in',
    'renderer.skill.tab.analyze': 'Analyze & Optimize',
    'renderer.skill.action.refresh': 'Refresh',
    'renderer.skill.action.add': 'Add Skill',
    'renderer.skill.add.fromDir': 'Install from Folder',
    'renderer.skill.add.fromDirHint': 'Pick a folder containing SKILL.md',
    'renderer.skill.add.fromZip': 'Install from ZIP',
    'renderer.skill.add.fromZipHint': 'Pick a .zip skill package',
    'renderer.skill.add.batchImport': 'Batch Import',
    'renderer.skill.add.batchImportHint': 'Scan a folder and import skills in bulk',
    'renderer.skill.add.fromUrl': 'Install from URL',
    'renderer.skill.add.fromUrlHint': 'ZIP download link',
    'renderer.skill.scrollLeft': 'Scroll left',
    'renderer.skill.scrollRight': 'Scroll right',

    // ========== Renderer：注册源标语 ==========
    'renderer.skill.defaultSlogan': 'Skills make agents omnipotent',
    'renderer.skill.slogan.matrix': 'Empower your agent with skills',
    'renderer.skill.slogan.clawhub': 'Community-driven, explore endless skills',
    'renderer.skill.slogan.skillhub': 'A skills community optimized for Chinese users',
    'renderer.skill.slogan.modelscope': 'Community skill components, unlimited possibilities for your models',

    // ========== Renderer：列表 / 搜索 ==========
    'renderer.skill.search.resultCount': 'Showing ${count} of ${total}',
    'renderer.skill.search.totalResults': 'Results: ${count}',
    'renderer.skill.search.noResultsFor': 'No skills match "${query}"',
    'renderer.skill.search.placeholder': 'Search skills in ${label}...',
    'renderer.skill.search.placeholder.installed': 'Search installed skills...',
    'renderer.skill.search.placeholder.external': 'Search external skills...',
    'renderer.skill.search.placeholder.builtin': 'Search built-in skills...',
    'renderer.skill.search.placeholder.analyze': 'Search by skill name, ID or description...',
    'renderer.skill.search.searching': 'Searching...',
    'renderer.skill.search.refreshing': 'Refreshing...',
    'renderer.skill.loading': 'Loading...',
    'renderer.skill.empty.noMatch': 'No matching skills',
    'renderer.skill.empty.noMatchTry': 'Try a different keyword',
    'renderer.skill.empty.installed': 'No skills installed',
    'renderer.skill.empty.installedHint': 'Install via "+" in the top-right corner or switch to another tab',
    'renderer.skill.empty.external': 'No external skills',
    'renderer.skill.empty.externalHint':
        'Configure folders in skillmgr.external_paths and external skills will show up here',
    'renderer.skill.empty.builtin': 'No built-in skills',
    'renderer.skill.empty.builtinHint': 'Built-in skills appear once the corresponding app is enabled',
    'renderer.skill.count.installed': '${count} skills installed',
    'renderer.skill.count.external': '${count} external skills',
    'renderer.skill.count.builtin': '${count} built-in skills',
    'renderer.skill.pluginManaged.before': 'Registered & managed by ',
    'renderer.skill.pluginManaged.after': '',
    'renderer.skill.detail.loadingTools': 'Loading bundled tools…',
    'renderer.skill.error.connect': 'Cannot connect to the skill service',
    'renderer.skill.error.load': 'Load failed',
    'renderer.skill.error.refresh': 'Refresh failed',
    'renderer.skill.error.loadMore': 'Load more failed',
    'renderer.skill.error.searchFailed': 'Search failed',
    'renderer.skill.error.searchTimeout': 'Search timed out; check your network and try again',
    'renderer.skill.error.loadTimeout': 'Load timed out',
    'renderer.skill.error.networkTitle': 'Network error',
    'renderer.skill.error.networkHint': 'Your network appears to be offline. Check your connection and try again',
    'renderer.skill.error.retry': 'Retry',

    // ========== Renderer：安装 / 删除 / 启停 ==========
    'renderer.skill.install.success': 'Installed',
    'renderer.skill.install.failed': 'Installation Failed',
    'renderer.skill.install.installedAs': 'Installed as "${name}"',
    'renderer.skill.install.overwritten': 'Skill "${name}" overwritten',
    'renderer.skill.install.doneWithName': 'Skill "${name}" installed',
    'renderer.skill.install.added': 'Skill "${name}" added',
    'renderer.skill.add.failed': 'Add Failed',
    'renderer.skill.delete.title': 'Delete Skill',
    'renderer.skill.delete.confirm': 'Delete skill "<b>${id}</b>"? Reinstall it if you want it back.',
    'renderer.skill.delete.deleted.title': 'Deleted',
    'renderer.skill.delete.deleted.message': 'Skill "${id}" removed',
    'renderer.skill.delete.failed': 'Delete Failed',
    'renderer.skill.delete.deleting': 'Deleting skills…',
    'renderer.skill.delete.progress': '${done} / ${total}',
    'renderer.skill.delete.progressFailed': ' (${count} failed)',
    'renderer.skill.deleteAll.done': 'Batch Delete Complete',
    'renderer.skill.deleteAll.summary': '${deleted} deleted',
    'renderer.skill.deleteAll.failedSuffix': ', ${count} failed',
    'renderer.skill.batch.more': 'Batch Operations',
    'renderer.skill.batch.check': 'Select this skill',
    'renderer.skill.batch.menu.headPick': 'Select',
    'renderer.skill.batch.menu.pickAll': 'Select All',
    'renderer.skill.batch.menu.pickAllHintDone': 'All ${count} items already selected',
    'renderer.skill.batch.menu.pickAllHintTotal': '${count} items in total',
    'renderer.skill.batch.menu.pickAllHintProgress': '${total} in total · ${count} selected · ${remaining} to add',
    'renderer.skill.batch.menu.pickVisible': 'Select Search Results',
    'renderer.skill.batch.menu.pickVisibleHintNone': 'No matches',
    'renderer.skill.batch.menu.pickVisibleHintDone': 'All ${count} results are already selected',
    'renderer.skill.batch.menu.pickVisibleHintAdd': '${count} results · ${added} new · ${total} will be selected',
    'renderer.skill.batch.menu.clear': 'Clear Selection',
    'renderer.skill.batch.menu.clearHint': 'Deselect all ${count} selected items',
    'renderer.skill.batch.menu.headExec': 'Batch Actions · on selection',
    'renderer.skill.batch.menu.enable': 'Batch Enable',
    'renderer.skill.batch.menu.enableHint': 'Enable ${count} selected · grayed out when all enabled',
    'renderer.skill.batch.menu.disable': 'Batch Disable',
    'renderer.skill.batch.menu.disableHint': 'Disable ${count} selected · grayed out when all disabled',
    'renderer.skill.batch.menu.delete': 'Batch Delete',
    'renderer.skill.batch.menu.deleteHint': 'Delete ${count} selected · confirmation required',
    'renderer.skill.batch.menu.empty':
        'Select skills first (via the menu above after searching, or by checking cards), then run batch actions here.',
    'renderer.skill.batch.tray.label': '<b>${count}</b> selected',
    'renderer.skill.batch.tray.remove': 'Deselect',
    'renderer.skill.batch.tray.clear': 'Clear selection',
    'renderer.skill.batch.enable.done': 'Batch Enable Complete',
    'renderer.skill.batch.enable.summary': '${count} skills enabled',
    'renderer.skill.batch.disable.done': 'Batch Disable Complete',
    'renderer.skill.batch.disable.summary': '${count} skills disabled',
    'renderer.skill.batch.delete.title': 'Batch Delete Skills',
    'renderer.skill.batch.delete.message':
        'Delete the <b>${count}</b> selected skills?<br>Reinstall them if you want them back.',
    'renderer.skill.batch.delete.confirm': 'Delete',
    'renderer.skill.toggle.enableHint': 'Enabled, click to disable',
    'renderer.skill.toggle.disableHint': 'Disabled, click to enable',
    'renderer.skill.toggle.blacklistHint': 'Blacklisted; enabling requires confirmation',
    'renderer.skill.toggle.done.enable': 'Enabled',
    'renderer.skill.toggle.done.disable': 'Disabled',
    'renderer.skill.toggle.done.message': 'Skill "${id}" ${action}',
    'renderer.skill.toggle.failed': 'Action Failed',
    'renderer.skill.tag.unavailable': 'Unavailable',
    'renderer.skill.badge.blacklist': '⚠ Malicious skill',
    'renderer.skill.action.delete': 'Delete',

    // ========== Renderer：详情 ==========
    'renderer.skill.detail.builtinTools': 'Built-in tools (${count})',
    'renderer.skill.detail.paramName': 'Name',
    'renderer.skill.detail.paramType': 'Type',
    'renderer.skill.detail.paramRequired': 'Required',
    'renderer.skill.detail.paramOptional': 'Optional',
    'renderer.skill.detail.required': 'Required',
    'renderer.skill.detail.optional': 'Optional',
    'renderer.skill.detail.noParams': 'No parameters',
    'renderer.skill.detail.author': 'Author',
    'renderer.skill.detail.source': 'Source',
    'renderer.skill.detail.sourceExternal': 'External folder',
    'renderer.skill.detail.app': 'App',
    'renderer.skill.detail.license': 'License',
    'renderer.skill.detail.compatibility': 'Compatibility',
    'renderer.skill.detail.allowedTools': 'Allowed tools',
    'renderer.skill.detail.installPath': 'Install path',
    'renderer.skill.detail.externalPath': 'External path',
    'renderer.skill.detail.skillDir': 'Skill directory',
    'renderer.skill.detail.resources': 'Resources',
    'renderer.skill.detail.done': 'Done',
    'renderer.skill.detail.deleteSkill': 'Delete Skill',
    'renderer.skill.detail.installSkill': 'Install Skill',
    'renderer.skill.detail.close': 'Close',
    'renderer.skill.detail.descLabel': 'About',
    'renderer.skill.detail.contentLabel': 'Skill Content',
    'renderer.skill.detail.metadataLabel': 'Details',

    // ========== Renderer：黑名单确认 ==========
    'renderer.skill.blacklist.defaultEvidence':
        'This skill was blocked by the security gateway for malicious behavior and blacklisted',
    'renderer.skill.blacklist.confirmTitle': 'Enable Malicious Skill?',
    'renderer.skill.blacklist.confirmPrefix':
        'Skill <strong>${name}</strong> has been flagged as malicious, for the following reasons:',
    'renderer.skill.blacklist.confirmSuffix': 'Enabling this skill may pose security risks. Continue?',
    'renderer.skill.blacklist.confirmEnable': 'Enable Anyway',

    // ========== Renderer：批量导入 ==========
    'renderer.skill.batch.title': 'Batch Import Skills',
    'renderer.skill.batch.scanning': 'Scanning folder…',
    'renderer.skill.batch.scanFound': 'Found <b>${count}</b> skills',
    'renderer.skill.batch.scanDone': 'Scan complete',
    'renderer.skill.batch.scanTotal': 'Found <b>${count}</b> skills in total',
    'renderer.skill.batch.importing': 'Importing…',
    'renderer.skill.batch.importProgress': '${index} / ${total}',
    'renderer.skill.batch.importProgressFailed': ' (${count} failed)',
    'renderer.skill.batch.empty': 'No skills found in the selected folder',
    'renderer.skill.batch.failures': 'Failure details:',
    'renderer.skill.batch.importDone': 'Import complete',
    'renderer.skill.batch.importDoneSummary': '${success} succeeded',
    'renderer.skill.batch.failedSuffix': ', ${count} failed',
    'renderer.skill.batch.confirmImport': 'Import (${count})',
    'renderer.skill.batch.stop': 'Stop Import',

    // ========== Renderer：元数据导入 ==========
    'renderer.skill.metaImport.title': 'Import Skill Metadata',
    'renderer.skill.metaImport.importing': 'Importing metadata…',
    'renderer.skill.metaImport.done.title': 'Import Complete',
    'renderer.skill.metaImport.failed.title': 'Import Failed',
    'renderer.skill.metaImport.doneSummary': '${success} succeeded',
    'renderer.skill.metaImport.failedSuffix': ', ${count} failed',
    'renderer.skill.metaImport.skippedSuffix': ', ${count} skipped',

    // ========== Renderer：分析与优化 ==========
    'renderer.skill.analyze.empty': 'No skills to analyze',
    'renderer.skill.analyze.emptyHint': 'Install skills first',
    'renderer.skill.analyze.task.testrun': 'Running test cases',
    'renderer.skill.analyze.task.testgen': 'Generating test cases',
    'renderer.skill.analyze.task.analyze': 'Analyzing skill dependencies',
    'renderer.skill.analyze.stopTest': '⏹ Stop Tests',
    'renderer.skill.analyze.stopAnalyze': '⏹ Stop Analysis',
    'renderer.skill.analyze.noMatch': 'No matching skills',
    'renderer.skill.analyze.viewError': 'View Error',
    'renderer.skill.analyze.deps': 'Dependencies',
    'renderer.skill.analyze.testCases': 'Test cases',
    'renderer.skill.analyze.totalSkills': '${count} skills in total',
    'renderer.skill.analyze.selectedSuffix': ', ${count} selected',
    'renderer.skill.analyze.perPage': 'Per page',
    'renderer.skill.analyze.page.first': 'First',
    'renderer.skill.analyze.page.prev': 'Prev',
    'renderer.skill.analyze.page.next': 'Next',
    'renderer.skill.analyze.page.last': 'Last',
    'renderer.skill.analyze.deselect': 'Deselect',
    'renderer.skill.analyze.deselectWithCount': 'Deselect (${count})',
    'renderer.skill.analyze.menu.analyze': 'Analyze Dependencies',
    'renderer.skill.analyze.menu.analyzeSelected': 'Analyze selected skills',
    'renderer.skill.analyze.menu.analyzeAll': 'Analyze all skills',
    'renderer.skill.analyze.menu.genTest': 'Generate Test Cases',
    'renderer.skill.analyze.menu.genTestSelected': 'Generate test cases for selected skills',
    'renderer.skill.analyze.menu.genTestAll': 'Generate test cases for all skills',
    'renderer.skill.analyze.menu.runTest': 'Run Tests',
    'renderer.skill.analyze.menu.runTestSelected': 'Test selected skills',
    'renderer.skill.analyze.menu.runTestAll': 'Test all skills',
    'renderer.skill.analyze.menu.runTestUnpassedSelected': 'Run failed cases of selected skills',
    'renderer.skill.analyze.menu.runTestUnpassedAll': 'Run failed cases of all skills',
    'renderer.skill.analyze.menu.stats': 'Statistics',
    'renderer.skill.analyze.menu.export': 'Export',
    'renderer.skill.analyze.menu.exportMetaSelected': 'Metadata of selected skills',
    'renderer.skill.analyze.menu.exportMetaAll': 'All metadata',
    'renderer.skill.analyze.menu.exportHtml': 'Export as standalone HTML',
    'renderer.skill.analyze.menu.import': 'Import',
    'renderer.skill.analyze.menu.prompts': 'Prompts',
    'renderer.skill.analyze.menu.delete': 'Delete',
    'renderer.skill.analyze.menu.deleteMetaSelected': 'Delete metadata of selected skills',
    'renderer.skill.analyze.menu.deleteMetaAll': 'Delete all metadata',
    'renderer.skill.analyze.concurrency': 'Concurrency',
    'renderer.skill.analyze.timeout': 'Timeout (minutes)',
    'renderer.skill.analyze.timeoutPlaceholder': 'Unlimited',
    'renderer.skill.analyze.sort': 'Sort',
    'renderer.skill.analyze.sort.addedAt': 'Added',
    'renderer.skill.analyze.sort.name': 'Name',
    'renderer.skill.analyze.selectAll': 'Select All',
    'renderer.skill.analyze.selectAllPage': 'Select this page',
    'renderer.skill.analyze.tag.external': 'External',
    'renderer.skill.analyze.tag.builtin': 'Built-in',
    'renderer.skill.analyze.toolCount': '${count} tools',
    'renderer.skill.analyze.matchScore': 'Match ${score}',
    'renderer.skill.analyze.selectFirst': 'Select skills to analyze first',
    'renderer.skill.analyze.selectFirstTestgen': 'Select skills for test generation first',
    'renderer.skill.analyze.selectFirstRunTest': 'Select skills to test first',
    'renderer.skill.analyze.selectFirstExport': 'Select skills to export metadata first',
    'renderer.skill.analyze.selectFirstDeleteMeta': 'Select skills to delete metadata for first',
    'renderer.skill.analyze.selectFirstStats': 'Select skills to view statistics first',
    'renderer.skill.analyze.startFailed': 'Failed to start analysis: ${message}',
    'renderer.skill.analyze.testStartFailed': 'Failed to start tests: ${message}',
    'renderer.skill.analyze.rerunFailed': 'Rerun failed: ${message}',
    'renderer.skill.analyze.rerunRunning': '⏳ Running...',
    'renderer.skill.analyze.rerun': '🔄 Rerun',
    'renderer.skill.analyze.noTestInfo': 'Selected skills have no test info; generate test cases first',

    // ========== Renderer：导出 ==========
    'renderer.skill.export.modalTitle': 'Export Metadata',
    'renderer.skill.export.includeDeps': 'Include dependency info',
    'renderer.skill.export.testCases': 'Test cases',
    'renderer.skill.export.testAll': 'Include all test cases',
    'renderer.skill.export.testPassed': 'Include passed test cases only',
    'renderer.skill.export.testNone': 'Exclude test cases',
    'renderer.skill.export.includeResults': 'Include test run results',
    'renderer.skill.export.button': 'Export',
    'renderer.skill.export.dialogTitle': 'Export Skill Metadata',
    'renderer.skill.export.htmlDialogTitle': 'Export Standalone HTML',
    'renderer.skill.export.success.title': 'Export Complete',
    'renderer.skill.export.success.message': 'Exported metadata for ${count} skills',
    'renderer.skill.export.success.failedSuffix': '${count} skills failed to export',
    'renderer.skill.export.failed.title': 'Export Failed',
    'renderer.skill.export.selectZip': 'Select a .zip file',

    // ========== Renderer：提示词管理 ==========
    'renderer.skill.prompts.title': 'Prompt Management',
    'renderer.skill.prompts.loading': 'Loading…',
    'renderer.skill.prompts.loadFailed': 'Load failed: ${message}',
    'renderer.skill.prompts.saved': 'Prompts saved',
    'renderer.skill.prompts.saveFailed': 'Save failed: ${message}',
    'renderer.skill.prompts.deps.label': 'Dependency Analysis',
    'renderer.skill.prompts.deps.title': 'Dependency analysis extra prompt',
    'renderer.skill.prompts.deps.hint':
        'Appended after the base prompt of dependency analysis tasks. Leave empty for none.',
    'renderer.skill.prompts.deps.placeholder':
        'e.g. Pay extra attention to implicit dependencies in README, package.json and the scripts folder.',
    'renderer.skill.prompts.testgen.label': 'Test Generation',
    'renderer.skill.prompts.testgen.title': 'Test generation extra prompt',
    'renderer.skill.prompts.testgen.hint':
        'Appended after the base prompt of test generation tasks. Leave empty for none.',
    'renderer.skill.prompts.testgen.placeholder':
        'e.g. Prioritize auto-verifiable test cases with controllable side effects.',
    'renderer.skill.prompts.testrun.label': 'Test Run',
    'renderer.skill.prompts.testrun.title': 'Test run extra prompt',
    'renderer.skill.prompts.testrun.hint': 'Appended after the base prompt of test run tasks. Leave empty for none.',
    'renderer.skill.prompts.testrun.placeholder':
        'e.g. Check the working directory and required environment variables before running tests.',
    'renderer.skill.prompts.runtime.label': 'Runtime Metadata',
    'renderer.skill.prompts.runtime.title': 'Runtime dependency metadata extra prompt',
    'renderer.skill.prompts.runtime.hint':
        'Appended after the base prompt of dependency metadata tasks. Leave empty for none.',
    'renderer.skill.prompts.runtime.placeholder':
        'e.g. Pay extra attention to implicit dependencies in Dockerfile, Makefile and CI/CD configs.',

    // ========== Renderer：删除元数据确认 ==========
    'renderer.skill.metaDelete.confirmSelected':
        'Delete the metadata of <strong>${count}</strong> selected skills?<br><span style="color:#999;font-size:12px;">This cannot be undone.</span>',
    'renderer.skill.metaDelete.confirmAll':
        'Delete the metadata of <strong>all ${count} skills</strong>?<br><span style="color:#999;font-size:12px;">This cannot be undone.</span>',
    'renderer.skill.metaDelete.title': 'Confirm Deletion',
    'renderer.skill.metaDelete.confirmButton': 'Delete',
    'renderer.skill.metaDelete.done': 'Deleted: ${deleted} succeeded',
    'renderer.skill.metaDelete.notFoundSuffix': ', ${count} not found',
    'renderer.skill.metaDelete.failedSuffix': ', ${count} failed',
    'renderer.skill.metaDelete.failed': 'Delete failed: ${message}',

    // ========== Renderer：依赖 / 错误详情 ==========
    'renderer.skill.deps.title': 'Dependencies',
    'renderer.skill.deps.of': '${name} - dependencies',
    'renderer.skill.deps.env': 'Environment variables',
    'renderer.skill.deps.python': 'Python packages',
    'renderer.skill.deps.npm': 'npm packages',
    'renderer.skill.deps.commands': 'System commands',
    'renderer.skill.deps.col.name': 'Name',
    'renderer.skill.deps.col.required': 'Required',
    'renderer.skill.deps.col.desc': 'Description',
    'renderer.skill.deps.col.package': 'Package',
    'renderer.skill.deps.col.version': 'Version',
    'renderer.skill.deps.col.command': 'Command',
    'renderer.skill.deps.none': 'No dependencies detected',
    'renderer.skill.errorDetail.title': 'Error Details',
    'renderer.skill.errorDetail.of': '${name} - analysis errors',
    'renderer.skill.testStats.summary': ' (${total} total, ${passed} passed, ${failed} failed)',
    'renderer.skill.testStats.title': 'Unit Test Results',
    'renderer.skill.testStats.of': '${name} - test cases (${count} total)',
    'renderer.skill.testStats.pending': '⏳ Pending',
    'renderer.skill.testStats.passed': '✅ Passed',
    'renderer.skill.testStats.failed': '❌ Failed',
    'renderer.skill.testStats.skipped': '⏭️ Skipped',
    'renderer.skill.testStats.failureCategory': 'Failure category',
    'renderer.skill.failure.misconfigured': 'Misconfigured',
    'renderer.skill.failure.dependencyRuntime': 'Dependency & runtime issues',
    'renderer.skill.failure.inputData': 'Input data issues',
    'renderer.skill.failure.externalService': 'External service issues',
    'renderer.skill.failure.skillImplementation': 'Skill implementation issues',
    'renderer.skill.testStats.error': 'Error',
    'renderer.skill.testStats.prompt': 'Test prompt',
    'renderer.skill.testStats.expected': 'Expected',
    'renderer.skill.testcase.gotoTask': 'Open this test task in the GUI',
    'renderer.skill.testcase.viewTask': '📋 View test task',
    'renderer.skill.testcase.rerunHint': 'Rerun this test case',
    'renderer.skill.testcase.rerunLabel': ' Rerun',
    'renderer.skill.testcase.title': 'Test Cases',
    'renderer.skill.notify.title': 'Skills',
    'renderer.skill.testStats.actual': 'Actual',

    // ========== Renderer：URL 安装 ==========
    'renderer.skill.url.title': 'Install Skill from URL',
    'renderer.skill.url.hint': 'Supports .zip URLs',

    // ========== Renderer：报告页 / 结果 ==========
    'report.testCmd': 'Skill test cases',
    'report.genCmd': 'Generate skill test cases',
    'report.opt.all': 'Generate test cases for all user-installed skills',
    'report.opt.mountOnly': 'Only show skills mounted via --skillmgr-mount-skill',
    'report.opt.autoRun': 'Run test cases automatically after generation',
    'report.opt.concurrency': 'Concurrency, default 5',
    'report.opt.export': 'Export path; exports to a temp folder when omitted',
    'report.opt.noSilent': 'Disable silent mode and show all log output',
    'analyzer.test.invalidResult':
        'The Agent did not return valid test result JSON after ${retries} attempts: ${reason}'
};
