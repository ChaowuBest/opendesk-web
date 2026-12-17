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
    'app.name': '本地模型',

    // 主进程：服务与二进制
    'error.binaryDownloadFailed': '下载 capsule 运行组件失败（HTTP ${status}）',
    'error.binaryDownloadEmpty': '下载到的 capsule 运行组件为空',
    'error.startFailed': '启动本地模型服务失败：${message}',
    'error.startTimeout': '本地模型服务启动超时，请稍后重试',
    'error.serviceStopped': '本地模型服务已退出：${message}',
    'error.requestFailed': '本地模型服务请求失败：${message}',
    'error.invalidModelId': '模型 ID 无效',
    'error.installing': '该模型正在安装中，请等待完成',
    'error.uninstalling': '该模型正在卸载中，请等待完成',
    'error.installFailed': '安装模型失败',
    'error.uninstallFailed': '卸载模型失败',
    'error.modelNotInstalled': '模型尚未安装：${id}',
    'error.defaultModelUnsupported': '该模型类型不支持设为默认模型：${id}',

    // 渲染侧
    'renderer.modelcapsule.title': '本地模型',
    'renderer.modelcapsule.subtitle': '端侧模型胶囊管理',
    'renderer.modelcapsule.summary': '已安装 ${installed} / ${total} 个模型',
    'renderer.modelcapsule.searchPlaceholder': '搜索模型名称、ID、描述或标签',
    'renderer.modelcapsule.refresh': '刷新',
    'renderer.modelcapsule.retry': '重试',
    'renderer.modelcapsule.loading': '加载中…',
    'renderer.modelcapsule.loadFailed': '加载模型列表失败',
    'renderer.modelcapsule.service.idle': '本地模型服务尚未启动',
    'renderer.modelcapsule.service.downloading': '正在下载 capsule 运行组件…',
    'renderer.modelcapsule.service.starting': '正在启动本地模型服务…',
    'renderer.modelcapsule.service.ready': '本地模型服务已就绪',
    'renderer.modelcapsule.service.errorTitle': '本地模型服务启动失败',
    'renderer.modelcapsule.service.port': '端口 ${port}',
    'renderer.modelcapsule.connection.baseUrl': 'OpenAI 兼容地址',
    'renderer.modelcapsule.connection.apiKey': 'API Key',
    'renderer.modelcapsule.connection.copy': '复制',
    'renderer.modelcapsule.connection.copied': '已复制',
    'renderer.modelcapsule.install': '安装',
    'renderer.modelcapsule.installing': '安装中…',
    'renderer.modelcapsule.uninstall': '卸载',
    'renderer.modelcapsule.uninstalling': '卸载中…',
    'renderer.modelcapsule.installed': '已安装',
    'renderer.modelcapsule.notInstalled': '未安装',
    'renderer.modelcapsule.setDefault': '设为默认',
    'renderer.modelcapsule.settingDefault': '设置中…',
    'renderer.modelcapsule.defaultBadge': '默认模型',
    'renderer.modelcapsule.state.idle': '就绪',
    'renderer.modelcapsule.state.launching': '启动中',
    'renderer.modelcapsule.state.running': '运行中',
    'renderer.modelcapsule.state.disabled': '已禁用',
    'renderer.modelcapsule.state.incompatible': '不兼容',
    'renderer.modelcapsule.state.failed': '异常',
    'renderer.modelcapsule.phase.queued': '排队中',
    'renderer.modelcapsule.phase.tgz': '下载模型包',
    'renderer.modelcapsule.phase.main': '下载权重',
    'renderer.modelcapsule.phase.other': '${phase}',
    'renderer.modelcapsule.weights': '权重 ${size}',
    'renderer.modelcapsule.empty': '暂无可用的模型',
    'renderer.modelcapsule.emptyHint': '暂时无法从模型仓库获取支持列表',
    'renderer.modelcapsule.noMatch': '没有匹配的模型',
    'renderer.modelcapsule.noMatchHint': '换个关键词试试',
    'renderer.modelcapsule.uninstallTitle': '卸载模型',
    'renderer.modelcapsule.uninstallMessage': '确定卸载「${name}」吗？已下载的模型和权重会被删除。',
    'renderer.modelcapsule.uninstallConfirm': '卸载',
    'renderer.modelcapsule.cancel': '取消',
    'renderer.modelcapsule.installedOn': '已安装模型：${name}'
};
