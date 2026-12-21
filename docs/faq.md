# 常见问题

[官网与视频演示](https://shanxixi0329-dev.github.io/DirectorTheater/workflow.html#demo) · [下载最新版](https://github.com/shanxixi0329-dev/DirectorTheater/releases/latest) · [图文上手](quickstart.md) · [会员激活](activation.md) · [返回项目首页](../README.md)

## 下载哪个文件？

普通安装选带 `Setup` 的 Windows x64 `.exe`。发布页另外提供 SHA-256 校验文件。[下载页](https://github.com/shanxixi0329-dev/DirectorTheater/releases/latest)

## 如何更新导演台？

V0.1.19 及更早版本需要手动下载一次新版，保存工作并退出后运行安装包。V0.1.20 起默认在启动后及每 6 小时检查一次，也可以用「帮助 → 检查更新」。发现新版本时，选「自动更新」下载并校验安装包，标准安装版可再选「退出时安装」。选「手动更新」会打开 GitHub 发布页。要关闭提醒，请进入「会员与设置 → 软件更新」。

## 检查更新失败怎么办？

V0.1.22 起先通过 GitHub API 查询最新版本。若请求超时、受限或缺少有效的安装包校验值，程序会自动读取 GitHub 发布页的备用清单。两条路径都失败时，窗口会分别显示原因。请求受限可稍后重试，连接失败可先检查网络。点击「手动更新」可打开发布页。

如果 V0.1.20 或 V0.1.21 一直提示无法读取版本信息，请从[发布页](https://github.com/shanxixi0329-dev/DirectorTheater/releases/latest)下载新版安装包并核对校验值，保存工作、退出导演台后安装。

## 更新后在哪里看改动？

本机更新完成后会弹出改动说明。如果还没看过，首次打开工作台时会显示「更新完成」。点击「知道了」或按 Esc 关闭。同一次更新只提醒一次。之后可在「帮助 → 本次更新内容」或「会员与设置 → 软件更新 → 本次更新内容」回看。说明随软件安装，断网或关闭自动检查后也能查看。

## 安装时为什么会显示未知发布者？

未签名的本机构建可能触发 Windows SmartScreen 提示。[微软 SmartScreen 说明](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)

从 GitHub 下载时，使用同一发布页提供的 `SHA256SUMS.txt` 核对安装程序。以下命令以 V0.1.23 构建文件名为例，运行时请填入实际下载的文件名。[Windows 安装包下载](https://github.com/shanxixi0329-dev/DirectorTheater/releases/latest)

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\DirectorTheater-Setup-0.1.23-win-x64.exe'
```

## 从哪里开始？

首次打开时，可以打开已有项目、从一份文件开始，或从空白新建。图文引导演示了如何选择集数、改稿保存和记录审片意见。[图文上手](quickstart.md)

## 试用结束还能看剧本吗？

可以继续打开和阅读项目。编辑、保存和生成需要有效授权。[会员激活](activation.md)

## 需要注册账号吗？

当前公开版不需要注册账号。点击右上角会员入口，复制电脑识别码发给管理员，收到激活码或 `.dtlicense` 文件后直接激活即可。[完整会员流程](activation.md)

## 怎么在另一台电脑上接着做？

把完整项目目录复制过去，或在另一台电脑上打开有权限的共享项目目录。应用内的 AI 服务和本机授权在新电脑上配置。

## 为什么 AI 生成或绑定视频提示缺少配置？

使用 AI 生成前，在应用里配置所需服务，并在规则页导入要求文件。制作台绑定视频时使用 FFmpeg 的 `ffprobe` 读取时长、分辨率等信息。若提示缺少 `ffprobe`，把其所在目录加入 Windows 系统 `PATH`，然后重启导演台。基本审片播放和项目初审可独立使用。

## 怎样启用新来稿初审？

在「项目初审 → 新审查」点击「选择组件文件夹」，选择已有配套安装中直接包含 `screening-engine.exe` 的目录。组件目录可保留预置红线、模型配置和本地数据。成功关联后就能选择待审来稿。只需查看已有报告时，可直接打开「初审记录」。

## 在哪里报错或提建议？

写清软件版本、操作步骤、预期结果和实际报错。使用脱敏截图或可公开的演示文件。[GitHub Issues](https://github.com/shanxixi0329-dev/DirectorTheater/issues)
