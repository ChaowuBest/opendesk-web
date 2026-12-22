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
    'card.startingSignIn': 'Starting sign-in to ${channel}…',
    'card.channelSignedIn': 'Signed in to ${channel}',
    'card.fileSent': '${type} file sent',
    'card.fileFailed': 'Failed to send file: ${error}',
    'card.scanTitle': 'Scan to sign in to ${channel}',
    'card.qr': '${channel} QR code',
    'card.scan': 'Scan the QR code with the corresponding app',
    'card.waiting': 'Waiting for scan…',
    'card.signedIn': 'Signed in',
    'card.qrExpired': 'Scan timed out. The QR code has expired.',
    'card.loginFailed': 'Sign-in failed',
    'card.unknown': 'Unknown error',
    'card.scanFeishu': 'Scan the QR code with the Feishu app',
    'card.create': 'Scan to create a Feishu bot',
    'card.created': 'Feishu bot created',
    'card.botQr': 'Feishu bot QR code',
    'card.waitScan': 'Waiting for scan',
    'card.createFailed': 'Creation failed',
    'card.botAuthorizationDenied': 'Authorization denied. The bot was not created.',
    'card.connectingFeishu': 'Connecting to Feishu…',
    'card.channelNotFound': 'Channel ${channel} not found',
    'card.qrUnsupported': '${channel} does not support QR code sign-in',
    'card.qrUnavailable': 'Could not generate a QR code',
    'card.botQrUnsupported': 'Creating a bot by scanning a QR code is not supported in this environment.',
    'card.botQrInvalidResponse': 'Invalid response when requesting a QR code.',
    'card.file': 'File',
    'app.name': 'Channels',
    'channel.event.connected': 'Channel connected',
    'channel.event.disconnected': 'Channel disconnected',
    'channel.event.message': 'Channel message received',
    'channel.event.contactsUpdated': 'Channel contacts updated',
    'channel.event.error': 'Channel error',
    'channel.event.loginStatus': 'Channel QR login progress',
    'channel.event.interaction': 'Channel user interaction (permission/ask)',
    'channel.permission.confirm': 'Allow',
    'channel.permission.deny': 'Deny',
    'channel.command.newSessionStarted': 'Started a new session. Your next message will go to a new task',
    'channel.command.executeFailed': 'Command failed',
    'channel.command.listHeader': 'Recent conversations',
    'channel.command.listHint':
        'Tip: send /list N to view up to N recent conversations (max 100); send /switch <index> to switch to a conversation',
    'channel.command.switchedTo': 'Successfully switched to task: ',
    'channel.command.listEmpty': 'No conversations to switch to yet',
    'channel.command.listCurrentMark': ' (current)',
    'channel.command.invalidSwitchIndex': 'Invalid index. Run /list first to see available conversations',
    'channel.command.invalidSwitchTarget': 'That conversation no longer exists. Run /list again',
    'channel.task.unnamed': 'Unnamed task',
    'channel.errorReply.auth':
        'Sorry, an authentication error occurred while processing your message (invalid or expired API key).\n\nError details: ${detail}\n\nPlease contact the administrator to check the model service API key configuration.',
    'channel.errorReply.permission':
        'Sorry, a permission error occurred while processing your message.\n\nError details: ${detail}\n\nPlease contact the administrator to check account permission settings.',
    'channel.errorReply.rateLimit':
        'Sorry, requests are being made too frequently or the quota has been exceeded.\n\nError details: ${detail}\n\nPlease try again later, or contact the administrator to check quota settings.',
    'channel.errorReply.network':
        'Sorry, a network error occurred while processing your message.\n\nError details: ${detail}\n\nPlease check your network connection and try again.',
    'channel.errorReply.modelConfig':
        'Sorry, a model configuration error occurred while processing your message.\n\nError details: ${detail}\n\nPlease contact the administrator to verify the model configuration.',
    'channel.errorReply.generic':
        'Sorry, an error occurred while processing your message.\n\nError details: ${detail}\n\nPlease contact the administrator to check the logs for details.',
    'channel.task.retryingNotice':
        'The task hit a model error and is automatically retrying now (attempt ${attempt}).\n\nError summary: ${summary}',
    'channel.task.retryNotice':
        'The task hit a model error and is automatically retrying (attempt ${attempt}); it will continue in about ${seconds} seconds.\n\nError summary: ${summary}'
};
