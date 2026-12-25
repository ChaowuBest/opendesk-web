/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import path from 'node:path';
import fs from 'node:fs';
import { getOpendeskDirectory } from './setting.js';

/**
 * 用户技能目录（apps/skills/resources）的唯一实现。
 * skillmgr 的 skillRegistry 与外部智能体迁移（utils/migration）共用，避免两处路径推导漂移。
 */
export function getUserSkillsDirectory(): string {
    const skillsDir = path.join(getOpendeskDirectory(), 'apps', 'skills', 'resources');
    if (!fs.existsSync(skillsDir)) fs.mkdirSync(skillsDir, { recursive: true });
    return skillsDir;
}
