import assert from 'node:assert/strict';
import test from 'node:test';

import { encodeIpv6Bytes } from '../../../../main/applications/mailbox/service/proxy-tunnel.js';

function hex(value) {
    return value === null ? null : Buffer.from(value).toString('hex');
}

test('压缩写法 ::1 展开为 16 字节', () => {
    const bytes = encodeIpv6Bytes('::1');

    assert.equal(bytes.length, 16);
    assert.equal(bytes[15], 1);
    assert.ok(bytes.subarray(0, 15).every((byte) => byte === 0));
});

test('2001:db8::1 按零压缩语义展开', () => {
    assert.equal(hex(encodeIpv6Bytes('2001:db8::1')), '20010db8000000000000000000000001');
});

test('完整 8 组形式保持原值', () => {
    assert.equal(hex(encodeIpv6Bytes('fe80:0000:0000:0000:0202:b3ff:fe1e:8329')), 'fe800000000000000202b3fffe1e8329');
});

test('内嵌 IPv4 的 IPv6 地址正确转换', () => {
    assert.equal(hex(encodeIpv6Bytes('::ffff:192.0.2.1')), '00000000000000000000ffffc0000201');
});

test('带方括号/zone id 的输入同样可解析', () => {
    assert.equal(hex(encodeIpv6Bytes('[2001:db8::1]')), '20010db8000000000000000000000001');
    assert.equal(hex(encodeIpv6Bytes('fe80::1%eth0')), 'fe800000000000000000000000000001');
});

test('非法 IPv6 输入返回 null，不会发出畸形地址段', () => {
    for (const bad of ['2001:db8:::1', '12345::1', '::1::2', '1:2:3', '2001:db8:1', '']) {
        assert.equal(encodeIpv6Bytes(bad), null, `expected null for ${JSON.stringify(bad)}`);
    }
});
