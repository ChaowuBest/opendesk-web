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
    'card.startingSignIn': '正在启动 ${channel} 登录流程...',
    'card.channelSignedIn': '渠道 ${channel} 登录成功！',
    'card.fileSent': '${type} 文件已发送',
    'card.fileFailed': '文件发送失败: ${error}',
    'card.scanTitle': '${channel} 扫码登录',
    'card.qr': '${channel} 二维码',
    'card.scan': '请使用对应 App 扫描上方二维码',
    'card.waiting': '等待扫码中...',
    'card.signedIn': '登录成功',
    'card.qrExpired': '等待扫码超时，二维码已过期',
    'card.loginFailed': '登录失败',
    'card.unknown': '未知错误',
    'card.scanFeishu': '请使用飞书 App 扫描上方二维码',
    'card.create': '飞书机器人扫码创建',
    'card.created': '飞书机器人创建成功',
    'card.botQr': '飞书机器人二维码',
    'card.waitScan': '等待扫码中',
    'card.createFailed': '创建失败',
    'card.botAuthorizationDenied': '用户拒绝了授权，机器人未创建。',
    'card.connectingFeishu': '正在连接飞书服务器…',
    'card.channelNotFound': '未找到渠道 ${channel}',
    'card.qrUnsupported': '${channel} 不支持扫码登录',
    'card.qrUnavailable': '未能生成二维码',
    'card.botQrUnsupported': '当前环境不支持扫码创建机器人',
    'card.botQrInvalidResponse': '获取二维码时返回的数据异常',
    'card.file': '文件',
    'app.name': '消息频道',
    'channel.event.connected': '渠道连接成功',
    'channel.event.disconnected': '渠道连接断开',
    'channel.event.message': '渠道收到消息',
    'channel.event.contactsUpdated': '渠道联系人更新',
    'channel.event.error': '渠道错误',
    'channel.event.loginStatus': '渠道扫码登录进度',
    'channel.event.interaction': '渠道用户交互（权限审批/提问）',
    'channel.permission.confirm': '允许',
    'channel.permission.deny': '拒绝',
    'channel.command.newSessionStarted': '已开启新会话，下一条消息将进入新任务',
    'channel.command.executeFailed': '命令执行失败',
    'channel.command.listHeader': '最近的对话',
    'channel.command.listHint':
        '提示：发送 /list N 可查看最近 N 条对话（最多 100）；发送 /switch 编号 可切换到对应对话',
    'channel.command.switchedTo': '成功切换到任务：',
    'channel.command.listEmpty': '暂无可切换的历史对话',
    'channel.command.listCurrentMark': '（当前）',
    'channel.command.invalidSwitchIndex': '无效的编号，请先用 /list 查看可切换的对话',
    'channel.command.invalidSwitchTarget': '该对话已不存在，请重新执行 /list',
    'channel.task.unnamed': '未命名任务',
    'channel.errorReply.auth':
        '抱歉，处理消息时遇到了认证错误（API Key 无效或已过期）。\n\n错误详情：${detail}\n\n请联系管理员检查模型服务的 API Key 配置。',
    'channel.errorReply.permission':
        '抱歉，处理消息时遇到了权限错误。\n\n错误详情：${detail}\n\n请联系管理员检查账户权限配置。',
    'channel.errorReply.rateLimit':
        '抱歉，当前请求过于频繁或已超出配额限制。\n\n错误详情：${detail}\n\n请稍后再试，或联系管理员检查配额设置。',
    'channel.errorReply.network': '抱歉，处理消息时遇到了网络错误。\n\n错误详情：${detail}\n\n请检查网络连接后重试。',
    'channel.errorReply.modelConfig':
        '抱歉，处理消息时遇到了模型配置错误。\n\n错误详情：${detail}\n\n请联系管理员检查模型配置是否正确。',
    'channel.errorReply.generic':
        '抱歉，处理消息时遇到了错误。\n\n错误详情：${detail}\n\n请联系管理员查看日志以了解详情。',
    'channel.task.retryingNotice': '任务遇到模型错误，正在进行第 ${attempt} 次自动重试。\n\n错误摘要：${summary}',
    'channel.task.retryNotice':
        '任务遇到模型错误，正在进行第 ${attempt} 次自动重试，约 ${seconds} 秒后继续。\n\n错误摘要：${summary}'
};
