# DirectorTheater 开发流程

主产品源码是 `D:\DirectorTheater\source`，产品是 Electron 应用。

## 日常开发

```powershell
cd D:\DirectorTheater\source
npm.cmd ci  # 首次在全新检出目录安装锁定依赖
npm.cmd start
```

验证功能时使用项目验证技能的隔离目录，避免覆盖用户当前实例。

## 修改前检查

```powershell
git status --short
npm run check
npm test
```

保留已有 `output\`、`work\` 和未提交资料。修改前定位调用方、资源路径、版本号和打包配置，再进行小步提交。

## 交付原则

每次改变都对应可运行的检查、测试或真实 UI Journey。单元测试覆盖逻辑，验证技能覆盖 Electron 用户路径，preflight 覆盖发布门禁。
