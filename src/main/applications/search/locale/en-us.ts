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
    'search.webfetch.charCount': '${count} characters',
    'search.webfetch.charCountOne': '${count} character',
    'search.webfetch.fetchingVia': '⏳ Fetching via ${name}…',
    'search.webfetch.retryVia': '⏳ Retrying ${name} (attempt ${attempt})…',
    'search.webfetch.direct': '⏳ Fetching the page directly…',
    'search.webfetch.directRetry': '⏳ Retrying direct fetch (attempt ${attempt})…',
    'search.webfetch.extractMeta': '⏳ Extracting meta tags…',
    'search.card.character': '${count} character',
    'search.card.characters': '${count} characters',
    'search.card.results': '${count} results',
    'search.card.result': '${count} result',
    'search.card.academic': 'Academic search (${engine})',
    'search.card.papers': '${count} papers',
    'search.card.paper': '${count} paper',
    'app.name': 'Fusion Search',

    // Search Tools
    'search.bing.name': 'Search (Bing)',
    'search.duckduckgo.name': 'Search (DuckDuckGo)',
    'search.brave.name': 'Search (Brave)',
    'search.tavily.name': 'Search (Tavily)',
    'search.bocha.name': 'Search (Bocha)',
    'search.exa.name': 'Search (Exa)',
    'search.deepseek.name': 'Search (DeepSeek)',
    'search.doubao.name': 'Search (Doubao)',
    'search.baidu.name': 'Search (Baidu)',
    'search.webfetch.name': 'Web Fetch',
    'search.webfetch.retryMeta': '⏳ Retrying meta tag extraction (attempt ${attempt})…',
    'search.webfetch.httpError': 'The server returned HTTP ${status}',
    'search.webfetch.errorPageTitle': 'The site returned an error page: ${title}',
    'search.webfetch.bodyTimeout': 'Reading the response body timed out after ${seconds}s',
    'search.webfetch.unavailable': 'Could not retrieve usable content from ${url}. Possible reasons:',
    'search.webfetch.possibleBotProtection':
        'The site may use bot protection, such as a Cloudflare JavaScript challenge',
    'search.webfetch.possibleDynamicPage': 'The page may rely on JavaScript to render its content',
    'search.webfetch.possibleLogin': 'The site may require a sign-in or special permission',
    'search.webfetch.useBrowser':
        'Use the use-browser skill to open the page in the built-in browser and read its full content.',
    'search.webfetch.httpOnlyUnavailable': 'The full page content could not be retrieved over HTTP alone.',
    'search.webfetch.metaOnly': 'Only the information in the page metadata is shown above. ${hint}',

    // Settings panel: search
    'sp.search.webTitle': 'Web Search Engines',
    'sp.search.webSubtitle': 'Channels used by WebSearch tool',
    'sp.search.webHint':
        'The default channel is used for all WebSearch calls. Channels requiring an API Key must be configured before they can be set as default.',
    'sp.search.webDisabled': 'Web search is disabled, WebSearch tool will be unavailable',
    'sp.search.academicTitle': 'Academic Search Engines',
    'sp.search.academicSubtitle': 'Channels used by AcademicSearch tool',
    'sp.search.academicDisabled': 'Academic search is disabled, AcademicSearch tool will be unavailable',
    'sp.search.status.default': 'Default',
    'sp.search.status.available': 'Available',
    'sp.search.status.needsKey': 'Requires API Key',
    'sp.search.setDefault': 'Set as default',
    'sp.search.save': 'Save',
    'sp.search.region': 'Search region',
    'sp.search.region.cn': 'China (cn.bing.com)',
    'sp.search.region.global': 'Global (www.bing.com)',
    'sp.search.channel.duckduckgo.desc': 'Privacy-focused free search engine',
    'sp.search.channel.bing.desc': 'Free web search engine, supports China and Global editions',
    'sp.search.channel.baidu.name': 'Baidu',
    'sp.search.channel.baidu.desc': 'Chinese web search engine, auto-filters ads',
    'sp.search.channel.tavily.desc': 'Search engine designed for AI',
    'sp.search.channel.brave.desc': 'Privacy-first search engine',
    'sp.search.channel.bocha.name': 'Bocha',
    'sp.search.channel.bocha.desc': 'Chinese search engine designed for AI',
    'sp.search.channel.exa.desc': 'AI-powered search engine',
    'sp.search.channel.deepseek.desc': 'Official search engine by DeepSeek',
    'sp.search.channel.doubao.name': 'Doubao',
    'sp.search.channel.doubao.desc': 'Doubao search engine by ByteDance, works with AgentPlan tokens',
    'sp.search.channel.arxiv.desc': 'Academic paper preprint search engine',
    'sp.search.channel.dblp.desc': 'Computer science literature database'
};
