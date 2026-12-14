#!/bin/sh
# Copyright (c) 2026 The OpenDesk Team
# OpenDesk is licensed under Mulan PSL v2.
# You can use this software according to the terms and conditions of the Mulan PSL v2.
# You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
# THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
# EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
# MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
# See the Mulan PSL v2 for more details.

# OpenDesk Web 容器入口（纯 Node）：参数原样传给 web-main，例如 --port 9000、--token xxx。
# 环境变量：OPENDESK_WEB_HOST / OPENDESK_WEB_PORT / OPENDESK_WEB_TOKEN / OPENDESK_CONFIG_DIRECTORY 等。
set -e

# OPENDESK_EXTRA_CA_CERTS：额外信任的 CA（如公司 TLS 拦截根证书）
. /usr/local/lib/opendesk/trust-extra-ca.sh
opendesk_trust_extra_ca

if [ -z "${OPENDESK_WEB_TOKEN:-}" ]; then
    echo "[opendesk] WARNING: OPENDESK_WEB_TOKEN is not set, anyone who can reach this port can use OpenDesk" >&2
fi

# 应用根目录作为工作目录：内置技能、语言包等资源按相对路径查找
cd /opt/opendesk
exec node dist/web-server/opendesk-web.mjs "$@"
