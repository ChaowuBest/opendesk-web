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
    'app.name': '回收站',

    // 渲染侧
    'renderer.filetrash.title': '回收站',
    'renderer.filetrash.summary': '${tasks} 个任务 · ${files} 个文件',
    'renderer.filetrash.searchPlaceholder': '搜索文件名或路径（支持 * 通配符）',
    'renderer.filetrash.searchClear': '清除搜索',
    'renderer.filetrash.taskFiles': '${count} 个文件',
    'renderer.filetrash.empty': '回收站是空的',
    'renderer.filetrash.emptyHint': '任务在沙箱中删除文件后会出现在这里',
    'renderer.filetrash.noMatch': '没有匹配的文件',
    'renderer.filetrash.noMatchHint': '换个文件名或路径片段试试',
    'renderer.filetrash.loading': '加载中…',
    'renderer.filetrash.loadFailed': '加载回收站失败',
    'renderer.filetrash.retry': '重试',
    'renderer.filetrash.unnamedTask': '未命名任务',
    'renderer.filetrash.focusEmpty': '该任务还没有删除过文件',
    'renderer.filetrash.columnName': '文件名称',
    'renderer.filetrash.columnTime': '操作时间',
    'renderer.filetrash.columnActions': '操作',
    'renderer.filetrash.lastMessage': '最后一条消息',
    'renderer.filetrash.pageInfo': '第 ${page} / ${pages} 页 · 共 ${count} 个文件',
    'renderer.filetrash.prevPage': '上一页',
    'renderer.filetrash.nextPage': '下一页',
    'renderer.filetrash.pageSizeLabel': '每页显示条数',
    'renderer.filetrash.open': '打开',
    'renderer.filetrash.opening': '打开中…',
    'renderer.filetrash.openTitle': '用系统默认应用打开回收站中的文件副本',
    'renderer.filetrash.restore': '找回',
    'renderer.filetrash.restoring': '找回中…',
    'renderer.filetrash.restoreTitle': '把文件复制回删除前的原始路径',
    'renderer.filetrash.justNow': '刚刚',
    'renderer.filetrash.minutesAgo': '${count} 分钟前',
    'renderer.filetrash.hoursAgo': '${count} 小时前',
    'renderer.filetrash.expand': '展开该任务的删除记录',
    'renderer.filetrash.collapse': '收起该任务的删除记录',

    // 打开 / 找回结果弹窗
    'renderer.filetrash.confirm': '知道了',
    'renderer.filetrash.cancel': '取消',
    'renderer.filetrash.openFailedTitle': '打开失败',
    'renderer.filetrash.openFailedMessage': '无法打开文件：\n${message}',
    'renderer.filetrash.restoreSuccessTitle': '找回成功',
    'renderer.filetrash.restoreSuccessMessage': '文件已复制回原路径：\n${path}',
    'renderer.filetrash.restoreFailedTitle': '找回失败',
    'renderer.filetrash.restoreFailedMessage': '文件找回失败：\n${message}',
    'renderer.filetrash.identicalTitle': '文件内容一致',
    'renderer.filetrash.identicalMessage': '回收站中的文件与目标路径下的现有文件内容一致，无需找回。\n${path}',
    'renderer.filetrash.overwriteTitle': '文件已存在',
    'renderer.filetrash.overwriteMessage': '目标路径已存在内容不同的文件（最后修改于 ${mtime}），是否覆盖？\n${path}',
    'renderer.filetrash.overwriteMessageNoTime': '目标路径已存在内容不同的文件，是否覆盖？\n${path}',
    'renderer.filetrash.overwriteConfirm': '覆盖',

    // 失败原因（找回/打开的失败弹窗与技术信息分离）
    'error.invalid_task_id': '任务标识无效',
    'error.invalid_uuid': '文件标识无效',
    'error.entry_not_found': '回收站里找不到这条记录，可能已被清理',
    'error.back_file_missing': '回收站里的文件已不存在',
    'error.parent_directory_failed': '无法创建原路径所在目录',
    'error.copy_failed': '复制文件失败',
    'error.missing_identifiers': '缺少任务或文件标识'
};
