# 应用启动和主工作台

## Sub-features

- 普通 Electron 启动
- 主工作台加载
- 左侧导航可见
- 设置入口提示可见

## How to get to it (user POV)

用 `node scripts/verify-directortheater.cjs --launch` 启动隔离实例，等待真实窗口标题出现。

## Driving it with AgentMouse

读取窗口文本或截图，确认 `制作总览`、`项目文件`、`审片意见`、`项目规则` 和 `选择项目`。点击 `项目文件` 后确认页面响应，再返回 `制作总览`。

## Gotchas

启动页没有项目数据时仍可通过。`--smoke` 退出是预期行为，不能作为这个 Journey 的证据。
