"""Run the packaged review engine for DirectorTheater without creating a window."""

import ctypes
from html import escape
import io
import json
import os
from pathlib import Path
import sys
import threading


def save_result(directory, status, error=""):
    temporary = directory / "worker-result.tmp"
    temporary.write_text(json.dumps({"status": status, "error": error}, ensure_ascii=False), encoding="utf-8")
    temporary.replace(directory / "worker-result.json")


def label_report_models(output, model):
    label = "请求模型 " + escape(model)
    for report in [output / "report.html", *output.glob("adapt_*.html")]:
        if not report.is_file():
            continue
        source = report.read_text(encoding="utf-8")
        updated = source.replace("模型 qwen-plus（temp 0.1）｜", label + "｜", 1) if report.name == "report.html" else source.replace(
            "· 模型 qwen-plus(temp 0.1)", "· " + label, 1)
        if updated != source:
            temporary = report.with_suffix(".tmp")
            temporary.write_text(updated, encoding="utf-8")
            temporary.replace(report)


class RunLog(io.TextIOBase):
    def __init__(self, stream, key):
        self.stream = stream
        self.key = key

    def write(self, text):
        safe_text = text.replace(self.key, "[API Key]") if self.key else text
        self.stream.write(safe_text)
        self.stream.flush()
        return len(text)

    def flush(self):
        self.stream.flush()


def watch_run(directory, parent_pid, finished, finish):
    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.restype = ctypes.c_void_p
    kernel.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
    kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    parent = kernel.OpenProcess(0x00100000, False, parent_pid) if parent_pid else None
    try:
        while not finished.is_set():
            if (directory / "cancel").exists() or (parent and kernel.WaitForSingleObject(parent, 0) == 0):
                try:
                    stopped = finish("cancelled")
                except OSError:
                    stopped = True
                if stopped:
                    os._exit(2)
                return
            finished.wait(0.2)
    finally:
        if parent:
            kernel.CloseHandle(parent)


def run(manifest):
    directory = manifest.parent
    key = os.environ.pop("DIRECTOR_SCREENING_API_KEY", "")
    parent_pid = int(os.environ.pop("DIRECTOR_SCREENING_PARENT_PID", "0") or 0)
    finished = threading.Event()
    result_lock = threading.Lock()

    def finish(status, error=""):
        with result_lock:
            if finished.is_set():
                return False
            save_result(directory, status, error)
            finished.set()
            return True

    with (directory / "progress.log").open("a", encoding="utf-8", buffering=1) as file:
        original_stdout, original_stderr = sys.stdout, sys.stderr
        sys.stdout = sys.stderr = RunLog(file, key)
        try:
            record = json.loads(manifest.read_text(encoding="utf-8"))
            names = record["inputNames"]
            if record["version"] != 2 or directory.name != record["id"] or not names:
                raise ValueError("无法读取本轮的初审配置。")
            if any(not isinstance(name, str) or name != Path(name).name or Path(name).suffix.lower() not in {".txt", ".docx"}
                   for name in names):
                raise ValueError("来稿文件名无效。")
            novels = [directory / "输入" / name for name in names]
            output = directory / "报告"
            if any(not novel.is_file() for novel in novels) or not output.is_dir():
                raise ValueError("本轮来稿或报告目录已移动。")
            if (directory / "cancel").exists():
                finish("cancelled")
                return 2
            threading.Thread(target=watch_run, args=(directory, parent_pid, finished, finish), daemon=True).start()

            import pipeline
            import redlines
            redlines.CONFIG = directory / "redlines.json"
            options = record["options"]
            sheet = directory / "红果数据.xlsx" if record.get("hasSheet") else None
            pipeline.run(novels, output, key, xlsx=sheet, adapt=options["adapt"], model=options["model"],
                         base_url=options["baseUrl"], progress=print)
            if not (output / "report.html").is_file() or not (output / "summary.json").is_file():
                raise RuntimeError("原版引擎没有生成完整的初审报告。")
            label_report_models(output, options["model"])
            finish("completed")
            return 0
        except Exception as error:
            message = str(error)
            if key:
                message = message.replace(key, "[API Key]")
            print(message)
            finish("failed", message[:1500])
            return 1
        finally:
            finished.set()
            sys.stdout, sys.stderr = original_stdout, original_stderr


if len(sys.argv) == 3 and sys.argv[1] == "--director-theater-worker":
    sys.exit(run(Path(sys.argv[2]).resolve(strict=True)))
