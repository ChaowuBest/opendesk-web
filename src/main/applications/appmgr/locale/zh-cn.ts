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
    'renderer.appmgr.market': '应用市场',
    'renderer.appmgr.installed': '已安装应用',
    'renderer.appmgr.builtin': '内置应用',
    'renderer.appmgr.builtinDescription': 'OpenDesk 内置系统应用，随主体一起安装和更新。',
    'renderer.appmgr.systemApp': '系统应用',
    'renderer.appmgr.activate': '激活应用',
    'renderer.appmgr.noDescription': '无描述',
    'renderer.appmgr.unnamedVersion': '未命名版本',
    'renderer.appmgr.edit': '编辑',
    'renderer.appmgr.delete': '删除',
    'renderer.appmgr.back': '返回',
    'renderer.appmgr.basicInfo': '基本信息',
    'renderer.appmgr.uploadIcon': '上传图标',
    'renderer.appmgr.saveInfo': '保存信息',
    'renderer.appmgr.currentVersion': '当前版本',
    'renderer.appmgr.versionTree': '版本树',
    'renderer.appmgr.modifyHint': '描述你对当前应用的修改需求，AI 将帮你完成修改…',
    'renderer.appmgr.submitModify': '提交修改需求',
    'renderer.appmgr.versionMeta': 'ID ${id} · 父版本 ${parent}',
    'renderer.appmgr.none': '无',
    'renderer.appmgr.confirmDelete': '删除应用 ${bundleName}？',
    'renderer.appmgr.modifyRequired': '请输入修改需求',
    'renderer.appmgr.modifyPending': '正在创建修改任务…',
    'renderer.appmgr.modifyCreated': '修改任务已创建 (${versionId})，Agent 正在处理中…完成后将自动刷新预览。',
    'renderer.appmgr.left': '向左滚动',
    'renderer.appmgr.right': '向右滚动',
    'renderer.appmgr.add': '添加应用',
    'renderer.appmgr.create': '创建应用',
    'renderer.appmgr.createHint': '生成一个最小应用模板',
    'renderer.appmgr.import': '导入应用',
    'renderer.appmgr.importHint': '从 zip 应用包安装',
    'renderer.appmgr.marketEmpty': '应用市场即将开放',
    'renderer.appmgr.marketHint':
        '这里会用于发现、搜索和安装由社区发布的 OpenDesk 应用。当前版本可以先通过右上角导入 zip 应用包。',
    'renderer.appmgr.installedEmpty': '还没有后装应用',
    'renderer.appmgr.installedHint': '点击右上角加号创建一个最小应用模板，或导入符合 AppSDK 清单格式的 zip 应用包。',
    'renderer.appmgr.bundle': '包名',
    'renderer.appmgr.name': '显示名称',
    'renderer.appmgr.description': '描述',
    'renderer.appmgr.nameHint': '我的应用',
    'renderer.appmgr.descriptionHint': '应用说明',
    'renderer.appmgr.cancel': '取消',
    'renderer.appmgr.submit': '创建',
    'renderer.appmgr.bundleRequired': '包名不能为空。',
    'renderer.appmgr.nameRequired': '包名和显示名称不能为空',
    'renderer.appmgr.reloadPreview': '刷新预览',
    'renderer.appmgr.selectZip': '请选择 .zip 应用包',
    'renderer.appmgr.invalidBundle':
        '包名只能包含小写字母、数字、点号和连字符，必须以小写字母开头，例如 abc.def 或 my-app。',
    'renderer.appmgr.imageReadFailed': '读取图片文件失败',
    'renderer.appmgr.modifyFailed': '创建修改任务失败: ${error}',
    'app.name': '应用工坊'
};
