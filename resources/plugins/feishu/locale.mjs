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
            'qr-unsupported': 'feishu: Creating a bot by scanning a QR code is not supported in this environment.',
            'qr-invalid-response': 'feishu: Invalid response when requesting a QR code.',
            'access-denied': 'feishu: Authorization denied.',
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
            'qr-unsupported': 'feishu: 当前环境不支持扫码创建机器人',
            'qr-invalid-response': 'feishu: 获取二维码时返回的数据异常',
            'access-denied': 'feishu: 用户拒绝了授权',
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
            'qr-unsupported': 'feishu: In dieser Umgebung kann kein Bot per QR-Code erstellt werden.',
            'qr-invalid-response': 'feishu: Ungültige Antwort beim Anfordern des QR-Codes.',
            'access-denied': 'feishu: Autorisierung verweigert.',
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
    es: {
        loginErrors: {
            'credentials-required': 'feishu: Se requieren el App ID y el App Secret.',
            'qr-unsupported': 'feishu: Este entorno no admite la creación de bots mediante códigos QR.',
            'qr-invalid-response': 'feishu: Se recibió una respuesta no válida al solicitar el código QR.',
            'access-denied': 'feishu: Se denegó la autorización.',
            'qr-timeout': 'feishu: Se agotó el tiempo para escanear. El código QR venció.'
        },
        label: 'Feishu',
        description: 'Canal de Feishu/Lark con conexión WebSocket persistente',
        connecting: 'Conectando',
        connectionFailed: 'Error de conexión',
        retryIn: (seconds) => `Se perdió la conexión. Se volverá a intentar en ${seconds} s.`,
        reconnectFailed: 'No se pudo restablecer la conexión',
        disconnected: 'Desconectado',
        connected: 'Conectado'
    },
    fr: {
        loginErrors: {
            'credentials-required': 'feishu: App ID et App Secret sont obligatoires.',
            'qr-unsupported': 'feishu: Cet environnement ne permet pas de créer un bot en scannant un code QR.',
            'qr-invalid-response': 'feishu: Réponse non valide lors de la demande du code QR.',
            'access-denied': 'feishu: Autorisation refusée.',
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
            'qr-unsupported': 'feishu: Lingkungan ini tidak mendukung pembuatan bot dengan memindai kode QR.',
            'qr-invalid-response': 'feishu: Respons tidak valid saat meminta kode QR.',
            'access-denied': 'feishu: Otorisasi ditolak.',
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
            'qr-unsupported': 'feishu: この環境では QR コードをスキャンしてボットを作成できません。',
            'qr-invalid-response': 'feishu: QR コードの取得時に無効な応答が返されました。',
            'access-denied': 'feishu: 承認が拒否されました。',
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
            'qr-unsupported': 'feishu: 이 환경에서는 QR 코드를 스캔하여 봇을 만들 수 없습니다.',
            'qr-invalid-response': 'feishu: QR 코드 요청에 대한 응답이 올바르지 않습니다.',
            'access-denied': 'feishu: 승인이 거부되었습니다.',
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
    pt: {
        loginErrors: {
            'credentials-required': 'feishu: O App ID e o App Secret são obrigatórios.',
            'qr-unsupported': 'feishu: Este ambiente não permite criar bots por meio da leitura de um código QR.',
            'qr-invalid-response': 'feishu: Resposta inválida ao solicitar o código QR.',
            'access-denied': 'feishu: Autorização negada.',
            'qr-timeout': 'feishu: O tempo para escanear acabou. O código QR expirou.'
        },
        label: 'Feishu',
        description: 'Canal do Feishu/Lark com conexão WebSocket persistente',
        connecting: 'Conectando',
        connectionFailed: 'Falha na conexão',
        retryIn: (seconds) => `Conexão perdida. Nova tentativa em ${seconds} s.`,
        reconnectFailed: 'Falha ao reconectar',
        disconnected: 'Desconectado',
        connected: 'Conectado'
    },
    ru: {
        loginErrors: {
            'credentials-required': 'feishu: необходимо указать App ID и App Secret.',
            'qr-unsupported': 'feishu: В этой среде нельзя создать бота, отсканировав QR-код.',
            'qr-invalid-response': 'feishu: При запросе QR-кода получен некорректный ответ.',
            'access-denied': 'feishu: В авторизации отказано.',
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
            'qr-unsupported': 'feishu: Bu ortamda QR kodu tarayarak bot oluşturma desteklenmiyor.',
            'qr-invalid-response': 'feishu: QR kodu isteğine geçersiz yanıt alındı.',
            'access-denied': 'feishu: Yetkilendirme reddedildi.',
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
