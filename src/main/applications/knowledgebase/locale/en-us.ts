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

import { enUs as toolNames } from '../../../../locale/en-us.js';

export const enUs: Record<string, string> = {
    'knowledgebase.list.loading': 'Loading knowledge bases…',
    'knowledgebase.list.none': 'No knowledge bases',
    'knowledgebase.list.failed': 'Loading failed',
    'knowledgebase.list.loaded': 'Knowledge base list retrieved',
    'card.results': 'Results: ${count}',
    'card.loading': 'Loading knowledge bases…',
    'card.failed': 'Failed to load',
    'card.empty': 'No knowledge bases',
    'card.loaded': 'Knowledge bases loaded',
    'app.name': 'Knowledge Base',
    'kb.retrieve.name': toolNames['tools.retrieveFromKnowledgeBase.name'],
    'kb.ask.name': toolNames['tools.askKnowledgeBase.name']
};
