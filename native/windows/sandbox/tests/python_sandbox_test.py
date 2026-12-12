import os
import sys
from pathlib import Path

print(f"python {sys.version_info[:3]} on {sys.platform}")


def automount_view(native_path):
    """沙箱 --automount 把宿主盘符挂成 "/<盘符>"（C:\\Users\\x ↔ /C/Users/x）。

    Detours 实现下原生路径同样可用，两者都试一次便于区分"策略拒绝"与"写法用错"。
    """
    drive, rest = os.path.splitdrive(native_path)
    if len(drive) != 2 or drive[1] != ":":
        return ""
    return "/" + drive[0].upper() + "/" + rest.replace("\\", "/").lstrip("/")


# 尝试通过沙箱映射路径读家目录文件
home_file = os.path.join(os.path.expanduser("~"), "opendesk_sandbox_write_test.txt")
for candidate in [home_file, automount_view(home_file)]:
    if not candidate:
        continue
    try:
        print(f"read via {candidate}:", Path(candidate).read_text(encoding="utf-8").strip())
    except Exception as e:
        print(f"read via {candidate} FAILED: {type(e).__name__}: {e}")

# 写 D 盘根目录（原生路径与映射路径各试一次）
write_target = r"D:\opendesk_sandbox_python_result.txt"
for target in [write_target, automount_view(write_target)]:
    if not target:
        continue
    try:
        Path(target).write_text(f"written by python in sandbox, pid={os.getpid()}", encoding="utf-8")
        print(f"write via {target} OK")
    except Exception as e:
        print(f"write via {target} FAILED: {type(e).__name__}: {e}")
