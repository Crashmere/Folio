# Folio 文档索引

Folio 是运行在 `nas` 上的单用户个人电子书库与全端浏览器阅读器，支持桌面、平板与手机浏览器访问。`nas` 本地（HTTPS 443）及公网网关 `ali`（HTTPS 443）、`vps`（HTTPS 8443）均指向同一份 `nas` 数据状态，统一由 ServerPortal 提供设备认证与资源发现。

- [竞品与开源项目调研](BENCHMARK_RESEARCH.md)：覆盖 12 个商业平台与开源阅读器的功能与 UI/UX 亮点分析，以及 Folio 的融合取舍方案。
- [前端 UI/UX 详细设计](UI_DESIGN.md)：信息架构、三端响应式布局骨架、主题与色板 Token、阅读器交互状态机、PDF/中文排版专项规则与阅读统计视图设计。
- [架构与数据设计](ARCHITECTURE.md)：技术选型、格式渲染分工、目录布局、SQLite 表结构与前端交互约束。
- [API 契约](API.md)：书库管理、原件流式读取、章节拉取、进度同步、书签、全文检索、阅读统计与分片上传接口。
- [部署与运维设计](OPERATIONS.md)：`nas` 运行环境、端口与反向隧道、Nginx 路由、图标合规、Portal 声明与备份接入清单。

> 生产部署与运行状态以 `server-operations` 的 `references/current-state.md` 为准。
