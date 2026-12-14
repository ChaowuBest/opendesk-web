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
        loginErrors: {
            'credentials-required': 'feishu: App ID and App Secret are required.',
            'qr-timeout': 'feishu: Scan timed out. The QR code has expired.'
        },
        label: 'Feishu',
        description: 'Feishu/Lark channel (WebSocket long connection)',
        connecting: 'Connecting',
        connectionFailed: 'Connection failed',
        retryIn: (seconds) => `Disconnected. Reconnecting in ${seconds} s.`,
        reconnectFailed: 'Reconnection failed',
        disconnected: 'Disconnected',
        connected: 'Connected'
    },
    zh: {
        loginErrors: {
            'credentials-required': 'feishu: App ID 和 App Secret 不能为空。',
            'qr-timeout': 'feishu: 等待扫码超时，二维码已过期'
        },
        label: '飞书',
        description: '飞书渠道（WebSocket 长连接）',
        connecting: '连接中',
        connectionFailed: '连接失败',
        retryIn: (seconds) => `连接断开，${seconds}s 后重连`,
        reconnectFailed: '重连失败',
        disconnected: '连接断开',
        connected: '已连接'
    },
    de: {
        loginErrors: {
            'credentials-required': 'feishu: App ID und App Secret sind erforderlich.',
            'qr-timeout': 'feishu: Die Wartezeit für das Scannen ist abgelaufen. Der QR-Code ist nicht mehr gültig.'
        },
        label: 'Feishu',
        description: 'Feishu/Lark-Kanal mit dauerhafter WebSocket-Verbindung',
        connecting: 'Verbindung wird hergestellt',
        connectionFailed: 'Verbindung fehlgeschlagen',
        retryIn: (seconds) => `Verbindung getrennt. Erneuter Versuch in ${seconds} s.`,
        reconnectFailed: 'Wiederherstellung der Verbindung fehlgeschlagen',
        disconnected: 'Getrennt',
        connected: 'Verbunden'
    },
    fr: {
        loginErrors: {
            'credentials-required': 'feishu: App ID et App Secret sont obligatoires.',
            'qr-timeout': 'feishu: Le délai de scan est écoulé. Le code QR a expiré.'
        },
        label: 'Feishu',
        description: 'Canal Feishu/Lark avec connexion WebSocket persistante',
        connecting: 'Connexion en cours',
        connectionFailed: 'Échec de la connexion',
        retryIn: (seconds) => `Connexion interrompue. Reconnexion dans ${seconds} s.`,
        reconnectFailed: 'Échec de la reconnexion',
        disconnected: 'Déconnecté',
        connected: 'Connecté'
    },
    id: {
        loginErrors: {
            'credentials-required': 'feishu: App ID dan App Secret wajib diisi.',
            'qr-timeout': 'feishu: Waktu pemindaian habis. Kode QR telah kedaluwarsa.'
        },
        label: 'Feishu',
        description: 'Kanal Feishu/Lark dengan koneksi WebSocket persisten',
        connecting: 'Menghubungkan',
        connectionFailed: 'Koneksi gagal',
        retryIn: (seconds) => `Koneksi terputus. Mencoba lagi dalam ${seconds} detik.`,
        reconnectFailed: 'Gagal terhubung kembali',
        disconnected: 'Terputus',
        connected: 'Terhubung'
    },
    ja: {
        loginErrors: {
            'credentials-required': 'feishu: App IDとApp Secretを入力してください。',
            'qr-timeout': 'feishu: スキャンがタイムアウトし、QRコードの有効期限が切れました。'
        },
        label: 'Feishu',
        description: 'Feishu/Lark チャネル（WebSocket 常時接続）',
        connecting: '接続中',
        connectionFailed: '接続に失敗しました',
        retryIn: (seconds) => `接続が切れました。${seconds}秒後に再接続します。`,
        reconnectFailed: '再接続に失敗しました',
        disconnected: '切断済み',
        connected: '接続済み'
    },
    ko: {
        loginErrors: {
            'credentials-required': 'feishu: App ID와 App Secret을 입력해야 합니다.',
            'qr-timeout': 'feishu: 스캔 시간이 초과되어 QR 코드가 만료되었습니다.'
        },
        label: 'Feishu',
        description: 'Feishu/Lark 채널(WebSocket 연결 유지)',
        connecting: '연결 중',
        connectionFailed: '연결 실패',
        retryIn: (seconds) => `연결이 끊겼습니다. ${seconds}초 후에 다시 연결합니다.`,
        reconnectFailed: '재연결 실패',
        disconnected: '연결 끊김',
        connected: '연결됨'
    },
    ru: {
        loginErrors: {
            'credentials-required': 'feishu: необходимо указать App ID и App Secret.',
            'qr-timeout': 'feishu: Сканирование не завершилось вовремя. Срок действия QR-кода истёк.'
        },
        label: 'Feishu',
        description: 'Канал Feishu/Lark с постоянным соединением WebSocket',
        connecting: 'Подключение',
        connectionFailed: 'Не удалось подключиться',
        retryIn: (seconds) => `Соединение разорвано. Повторная попытка через ${seconds} с.`,
        reconnectFailed: 'Не удалось восстановить соединение',
        disconnected: 'Соединение разорвано',
        connected: 'Подключён'
    },
    tr: {
        loginErrors: {
            'credentials-required': 'feishu: App ID ve App Secret zorunludur.',
            'qr-timeout': 'feishu: Tarama zaman aşımına uğradı. QR kodunun süresi doldu.'
        },
        label: 'Feishu',
        description: 'Kalıcı WebSocket bağlantısı kullanan Feishu/Lark kanalı',
        connecting: 'Bağlanıyor',
        connectionFailed: 'Bağlantı kurulamadı',
        retryIn: (seconds) => `Bağlantı kesildi. ${seconds} saniye sonra yeniden bağlanılacak.`,
        reconnectFailed: 'Yeniden bağlantı kurulamadı',
        disconnected: 'Bağlantı kesildi',
        connected: 'Bağlı'
    }
};

export function channelMessages(locale) {
    const language = localePrimaryTag(locale ?? '');
    return Object.hasOwn(messages, language) ? messages[language] : messages.en;
}
