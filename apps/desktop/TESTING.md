# Desktop 默认测试范围

`npm run test:desktop`（仓库根目录）或本目录 `npm test` 使用 `vitest.config.mjs` 自动发现全部子目录中的 `.test` / `.spec` 文件，支持 ts、tsx、mts、cts、js、jsx、mjs、cjs。不维护文件或功能目录白名单。

唯一整目录排除是 `node_modules`（依赖）、`generated` / `dist` / `dist-desktop` / `release`（生成或分发产物）、`coverage`（覆盖率产物）和 `.git`（仓库元数据）。`build/` 含维护的签名工具源码，仍参与发现。新功能目录不需要修改默认命令。

没有按操作系统静默排除的测试文件。平台专用行为在用例中显式声明 skip 条件及原因，并由测试输出报告；Windows 的既有 timeout 差异保留。这里的 Node 测试、真实 Electron fixture 和实际安装包验收属于不同层次。

根目录产品 suite 中的 `scripts/integration/desktopTestDiscovery.test.ts` 比较原生文件枚举和实际 Vitest discovery，验证三个历史遗漏文件，并在隔离临时根目录中添加未来目录与多种扩展名。它同时检查默认命令不重新引入位置参数过滤。测试发现阶段不执行合成 fixture。

界面端到端仍运行 `npm run qa:desktop:renderer`，使用独立 profile 和 loopback 模型 fixture；通过该测试不代表已安装产品或真实上游服务验收。
