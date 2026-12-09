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

export const zhCn: Record<string, string> = {
    'search.webfetch.charCount': '${count} 字符',
    'search.webfetch.charCountOne': '${count} 字符',
    'search.webfetch.fetchingVia': '⏳ 正在通过 ${name} 获取…',
    'search.webfetch.retryVia': '⏳ 正在重试 ${name} (第${attempt}次)…',
    'search.webfetch.direct': '⏳ 正在直接获取页面…',
    'search.webfetch.directRetry': '⏳ 正在重试直接获取 (第${attempt}次)…',
    'search.webfetch.extractMeta': '⏳ 正在提取 Meta 标签信息…',
    'search.card.character': '${count} 字符',
    'search.card.characters': '${count} 字符',
    'search.card.results': '${count} 条结果',
    'search.card.result': '${count} 条结果',
    'search.card.academic': '学术搜索 (${engine})',
    'search.card.papers': '${count} 篇论文',
    'search.card.paper': '${count} 篇论文',
    'app.name': '融合搜索',

    // Search Tools
    'search.bing.name': '搜索 (Bing)',
    'search.duckduckgo.name': '搜索 (DuckDuckGo)',
    'search.brave.name': '搜索 (Brave)',
    'search.tavily.name': '搜索 (Tavily)',
    'search.bocha.name': '搜索 (博查)',
    'search.exa.name': '搜索 (Exa)',
    'search.deepseek.name': '搜索 (DeepSeek)',
    'search.doubao.name': '搜索 (豆包)',
    'search.baidu.name': '搜索 (百度)',
    'search.webfetch.name': '网页获取',
    'search.webfetch.retryMeta': '⏳ 正在重试 Meta 提取 (第${attempt}次)…',
    'search.webfetch.httpError': '服务器返回了 HTTP ${status} 错误',
    'search.webfetch.errorPageTitle': '站点返回了错误页面：${title}',
    'search.webfetch.bodyTimeout': '读取响应体超时 (${seconds}秒)',
    'search.webfetch.unavailable': '无法获取 ${url} 的有效内容。可能的原因：',
    'search.webfetch.possibleBotProtection': '网站可能使用了反爬虫保护（如 Cloudflare JS 验证）',
    'search.webfetch.possibleDynamicPage': '页面内容可能完全由 JavaScript 动态渲染',
    'search.webfetch.possibleLogin': '网站可能需要登录或特殊授权',
    'search.webfetch.useBrowser': '需要使用 use-browser 技能打开内置浏览器获取网页完整内容。',
    'search.webfetch.httpOnlyUnavailable': '页面的完整内容无法通过纯 HTTP 请求获取。',
    'search.webfetch.metaOnly': '注意：仅从页面 meta 标签中提取到上述有限信息，${hint}',

    // Settings panel: 搜索设置
    'sp.search.webTitle': '网页搜索引擎',
    'sp.search.webSubtitle': 'WebSearch 工具使用的渠道',
    'sp.search.webHint': '默认渠道将用于所有 WebSearch 调用。需要 API Key 的渠道必须配置 Key 后才能设为默认。',
    'sp.search.webDisabled': '网页搜索已关闭，WebSearch 工具将不可用',
    'sp.search.academicTitle': '学术搜索引擎',
    'sp.search.academicSubtitle': 'AcademicSearch 工具使用的渠道',
    'sp.search.academicDisabled': '学术搜索已关闭，AcademicSearch 工具将不可用',
    'sp.search.status.default': '当前默认',
    'sp.search.status.available': '可用',
    'sp.search.status.needsKey': '需要 API Key',
    'sp.search.setDefault': '设为默认',
    'sp.search.save': '保存',
    'sp.search.region': '搜索区域',
    'sp.search.region.cn': '中国版 (cn.bing.com)',
    'sp.search.region.global': '全球版 (www.bing.com)',
    'sp.search.channel.duckduckgo.desc': '注重隐私的免费搜索引擎',
    'sp.search.channel.bing.desc': '免费的网页搜索引擎，支持中文版和全球版',
    'sp.search.channel.baidu.name': '百度',
    'sp.search.channel.baidu.desc': '中文网页搜索引擎，自动过滤广告',
    'sp.search.channel.tavily.desc': '专为AI设计的搜索引擎',
    'sp.search.channel.brave.desc': '隐私优先的搜索引擎',
    'sp.search.channel.bocha.name': '博查',
    'sp.search.channel.bocha.desc': '专为AI设计的中文搜索引擎',
    'sp.search.channel.exa.desc': 'AI驱动的搜索引擎',
    'sp.search.channel.deepseek.desc': '深度求索官方搜索引擎',
    'sp.search.channel.doubao.name': '豆包',
    'sp.search.channel.doubao.desc': '字节跳动旗下豆包搜索引擎, 可使用 AgentPlan 令牌登录',
    'sp.search.channel.arxiv.desc': '学术论文预印本搜索引擎',
    'sp.search.channel.dblp.desc': '计算机科学文献数据库'
};
