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

import { localePrimaryTag } from '@bitclub.ai/opendesk-plugin-sdk';

const messages = {
    en: {
        label: 'WeChat',
        description: 'WeChat channel (getUpdates long-poll + sendMessage)',
        connecting: 'Connecting',
        connected: 'Connected',
        authenticationFailed: 'Authentication failed',
        reconnecting: 'Reconnecting',
        connectionError: 'Connection error'
    },
    zh: {
        label: '微信',
        description: '微信渠道（长轮询接收与消息发送）',
        connecting: '连接中',
        connected: '已连接',
        authenticationFailed: '认证失败',
        reconnecting: '重连中',
        connectionError: '连接异常'
    },
    de: {
        label: 'WeChat',
        description: 'WeChat-Kanal mit Long Polling über getUpdates und Nachrichtenversand über sendMessage',
        connecting: 'Verbindung wird hergestellt',
        connected: 'Verbunden',
        authenticationFailed: 'Authentifizierung fehlgeschlagen',
        reconnecting: 'Verbindung wird wiederhergestellt',
        connectionError: 'Verbindungsfehler'
    },
    fr: {
        label: 'WeChat',
        description: 'Canal WeChat avec réception par interrogation longue via getUpdates et envoi via sendMessage',
        connecting: 'Connexion en cours',
        connected: 'Connecté',
        authenticationFailed: 'Échec de l’authentification',
        reconnecting: 'Reconnexion en cours',
        connectionError: 'Erreur de connexion'
    },
    id: {
        label: 'WeChat',
        description: 'Kanal WeChat dengan long polling melalui getUpdates dan pengiriman pesan melalui sendMessage',
        connecting: 'Menghubungkan',
        connected: 'Terhubung',
        authenticationFailed: 'Autentikasi gagal',
        reconnecting: 'Menghubungkan kembali',
        connectionError: 'Kesalahan koneksi'
    },
    ja: {
        label: 'WeChat',
        description: 'WeChat チャネル（getUpdates のロングポーリングで受信、sendMessage で送信）',
        connecting: '接続中',
        connected: '接続済み',
        authenticationFailed: '認証に失敗しました',
        reconnecting: '再接続中',
        connectionError: '接続エラー'
    },
    ko: {
        label: '위챗',
        description: '위챗 채널(getUpdates 롱 폴링으로 수신, sendMessage로 전송)',
        connecting: '연결 중',
        connected: '연결됨',
        authenticationFailed: '인증 실패',
        reconnecting: '다시 연결 중',
        connectionError: '연결 오류'
    },
    ru: {
        label: 'WeChat',
        description: 'Канал WeChat с длинным опросом через getUpdates и отправкой сообщений через sendMessage',
        connecting: 'Подключение',
        connected: 'Подключён',
        authenticationFailed: 'Ошибка аутентификации',
        reconnecting: 'Повторное подключение',
        connectionError: 'Ошибка соединения'
    },
    tr: {
        label: 'WeChat',
        description: 'getUpdates ile uzun yoklama yapan ve sendMessage ile ileti gönderen WeChat kanalı',
        connecting: 'Bağlanıyor',
        connected: 'Bağlı',
        authenticationFailed: 'Kimlik doğrulama başarısız',
        reconnecting: 'Yeniden bağlanıyor',
        connectionError: 'Bağlantı hatası'
    }
};

export function channelMessages(locale) {
    const language = localePrimaryTag(locale ?? '');
    return Object.hasOwn(messages, language) ? messages[language] : messages.en;
}
