"""Prepare a local runtime from the user-supplied Short Drama Review executable."""

import argparse
import hashlib
import json
import marshal
from pathlib import Path
import shutil
import struct
import sys
from tempfile import TemporaryDirectory
import zlib


SOURCE_SHA256 = "aa1d9542e1e152e7d1be271d0ab4944ebdc169b8f1b4d0af881ffa9c3aa1e127"
COOKIE = struct.Struct("!8sIIII64s")
TOC_ENTRY = struct.Struct("!IIIIBc")
MAGIC = b"MEI\x0c\x0b\x0a\x0b\x0e"


def bind_executable(image, bridge):
    if hashlib.sha256(image).hexdigest() != SOURCE_SHA256:
        raise ValueError("此版本尚未验证与导演台的启动桥接兼容。请使用已支持的短剧二审 Windows 程序。")
    cookie_at = len(image) - COOKIE.size
    magic, length, toc_offset, toc_size, python_version, library = COOKIE.unpack_from(image, cookie_at)
    if magic != MAGIC or python_version != 312:
        raise ValueError("短剧二审运行包格式不匹配。")
    archive_at = len(image) - length
    toc_at = archive_at + toc_offset
    toc = bytearray(image[toc_at:cookie_at])
    cursor = 0
    while cursor < len(toc):
        size, offset, compressed, raw_size, compression, kind = TOC_ENTRY.unpack_from(toc, cursor)
        name = toc[cursor + TOC_ENTRY.size:cursor + size].split(b"\0", 1)[0]
        if kind == b"s" and name == b"app":
            original = image[archive_at + offset:archive_at + offset + compressed]
            if compression:
                original = zlib.decompress(original)
            if len(original) != raw_size:
                raise ValueError("无法读取短剧二审入口。")
            wrapper = bridge + f"\n\nimport marshal\nlaunch(marshal.loads({original!r}))\n"
            compiled = marshal.dumps(compile(wrapper, "project-screening-bridge.py", "exec"))
            payload = zlib.compress(compiled, 9)
            TOC_ENTRY.pack_into(toc, cursor, size, toc_offset, len(payload), len(compiled), 1, kind)
            cookie = COOKIE.pack(MAGIC, length + len(payload), toc_offset + len(payload), toc_size, python_version, library)
            return image[:toc_at] + payload + toc + cookie
        cursor += size
    raise ValueError("没有找到短剧二审程序入口。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("original_exe", type=Path, help="用户本机的短剧二审.exe")
    parser.add_argument("output_directory", type=Path, help="新的 project-screening 文件夹，应位于导演台 resources 下")
    args = parser.parse_args()
    if sys.version_info[:2] != (3, 12):
        parser.error("准备短剧二审组件需要 Python 3.12。")
    source = args.original_exe.resolve(strict=True)
    destination = args.output_directory.resolve()
    if destination.exists():
        parser.error("输出目录已存在，请选择一个新目录。")

    bridge = Path(__file__).with_name("project-screening-bridge.py").read_text(encoding="utf-8")
    executable = bind_executable(source.read_bytes(), bridge)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".screening-build-", dir=destination.parent) as temporary:
        staging = Path(temporary) / destination.name
        staging.mkdir()
        (staging / "project-screening.exe").write_bytes(executable)
        for name in ("redlines.json", "hongguo.db"):
            neighbor = source.with_name(name)
            if neighbor.is_file():
                shutil.copy2(neighbor, staging / name)
        settings = source.with_name("app_settings.json")
        if settings.is_file():
            original = json.loads(settings.read_text(encoding="utf-8-sig"))
            public_settings = {key: original[key] for key in ("endpoint", "model") if isinstance(original.get(key), str)}
            (staging / settings.name).write_text(json.dumps(public_settings, ensure_ascii=False), encoding="utf-8")
        staging.rename(destination)
    print(f"Component ready at {destination}")


if __name__ == "__main__":
    main()
