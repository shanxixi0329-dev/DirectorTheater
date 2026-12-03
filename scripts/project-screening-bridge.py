"""Bind the original short-drama review window to a DirectorTheater run."""

import json
from pathlib import Path
import sys


def descendants(widget):
    for child in widget.winfo_children():
        yield child
        yield from descendants(child)


def launch(original_code):
    app_module = {"__name__": "director_theater_review", "__file__": __file__}
    exec(original_code, app_module)
    if len(sys.argv) == 1:
        return app_module["main"]()
    if len(sys.argv) != 3 or sys.argv[1] != "--director-theater-run":
        raise ValueError("初审启动参数无效。请从导演台打开。")

    manifest = Path(sys.argv[2]).resolve(strict=True)
    record = json.loads(manifest.read_text(encoding="utf-8"))
    name = record.get("inputName", "")
    if (manifest.name != "run.json" or record.get("version") != 1
            or manifest.parent.name != record.get("id") or Path(name).name != name
            or Path(name).suffix.lower() not in {".txt", ".docx"}):
        raise ValueError("无法读取本轮来稿。请从导演台重新打开初审。")
    directory = manifest.parent
    source = directory / "输入" / name
    output = directory / "报告"
    if not source.is_file() or not output.is_dir():
        raise FileNotFoundError("本轮的来稿或报告目录已移动。请从导演台重新打开初审。")

    root = app_module["tk"].Tk()
    app = app_module["App"](root)
    ttk = app_module["ttk"]
    app.mode.set("single")
    app.in_var.set(str(source))
    app.out_var.set(str(output))
    root.title(f"项目初审 · {record['projectTitle']} · 短剧二审")
    for widget in descendants(root):
        if isinstance(widget, ttk.Entry) and str(widget.cget("textvariable")) in {str(app.in_var), str(app.out_var)}:
            widget.state(["readonly"])
        elif isinstance(widget, ttk.Radiobutton) and str(widget.cget("variable")) == str(app.mode):
            widget.state(["disabled"])
        elif isinstance(widget, ttk.Button) and str(widget.cget("command")).endswith(("_pick_input", "_pick_out")):
            widget.state(["disabled"])

    root.after_idle(lambda: (directory / ".window-ready").touch())
    root.mainloop()
