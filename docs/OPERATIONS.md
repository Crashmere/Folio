# Folio 部署与运维设计

本文档记录 Folio 接入 `nas` 与公网网关（`ali`、`vps`）的规划清单。实施服务器操作前须先阅读 `server-operations` 技能与目标主机 `/opt/AGENTS.md`。

## 1. 主机角色与网络入口

- **运行主机**：`nas`，监听 `127.0.0.1:18090`（实施前通过 `ss -ltnp` 确认端口未占用）。
- **系统依赖**：`nas` 需安装 `poppler-utils` 与 `poppler-data`（供 `folio` 服务调用 `pdftoppm`、`pdftotext`、`pdfinfo` 提取 PDF 首页封面与逐页文本层索引；缺失时仅回退纯 Go `pdfcpu` 基础元数据解析）。
- **独立身份**：运行用户 `folio`，受限发布用户 `folio-deploy`，systemd 单体服务 `folio.service`。
- **公网网关**：`ali`（HTTPS 443）与 `vps`（HTTPS 8443）分别通过独立反向隧道转发 `18090`，不与现有的 `18080–18089` 隧道混用或触发其重启。
  - 新增 `reverse-tunnel@folio-ali.service` 与 `reverse-tunnel@folio-vps.service`（基于 `assets/nas/application-tunnel.conf.template`）。
  - 在 `ali` 与 `vps` 扩展 `PermitListen` 及对应密钥的 `permitlisten` 限制至 `18090`，热重载 `sshd`。

## 2. Nginx 路由契约（`deploy/nginx-location.conf`）

同步安装至 `nas`、`ali`、`vps` 的 `/etc/nginx/app-locations/folio.conf`：

| 匹配规则 | 认证与缓冲策略 | 说明 |
| --- | --- | --- |
| `^~ /folio/` | 继承 ServerPortal 认证；通过 `folio_upstream` 复用长连接（`proxy_next_upstream error`）；启用可压缩响应 gzip；`client_max_body_size 2m;` | 常规接口、EPUB 按需资源与前端静态资源 |
| `~ ^/folio/(?:favicon\.ico\|favicon\.svg\|apple-touch-icon\.png)$` | 仅放行匿名 `GET`/`HEAD` | 满足桌面与 iPhone 主屏幕图标合规 |
| `~ "^/folio/api/uploads/u_[0-9a-f]{32}$"` | `client_max_body_size 33m; proxy_request_buffering off; proxy_next_upstream off;` | 32 MiB 分片直传，读写超时 `660s` |
| `~ "^/folio/api/uploads/u_[0-9a-f]{32}/complete$"` | `client_max_body_size 2m; proxy_next_upstream off;` | 大体积电子书校验、解析与提交入库，读写超时 `660s` |
| `~ "^/folio/api/books/b_[0-9a-f]{32}/cover$"` | `client_max_body_size 20m; proxy_request_buffering off; proxy_next_upstream off;` | 封面上传直传，读写超时 `120s` |
| `~ "^/folio/api/books/b_[0-9a-f]{32}/(?:file\|download)$"` | `proxy_buffering off;` | 保证 `Range` 分片流式直出与大文件下载 |

## 3. 网站图标与移动端桌面入口

- 随前端构建生成 `favicon.svg`、`favicon.ico` 与不透明 180×180 PNG（`apple-touch-icon.png`），生成脚本与源图保留在 `web/` 中。
- 在统一 HTML 头部显式声明 `rel="apple-touch-icon" sizes="180x180" href="/folio/apple-touch-icon.png"`。
- 发布后执行 `scripts/check-site-icons.py` 与 `scripts/test-public-icons.py` 验收匿名图标访问与未授权 API 拦截。

## 4. Portal 注册、发布保护与备份契约

- **资源声明**：在 `deploy/portal.json` 完整声明 `data`、`originals`、`uploads`、`derived`、`releases`、`config`、`bin`、`docs` 目录及全部 API，发布至 `/opt/serverportal/registry.d/folio.json`。
- **升级保护**：首次受限发布前将 `folio` 注册到 `scripts/upgrade-state.py` 并同步至 `nas`。
- **全量备份**：在 `assets/nas/server-recovery.json` 与 `nas` 私有 `/etc/server-recovery.json` 的 `expectedApps` 中追加 `folio`，纳入 `server-recovery` 手工全量备份，涵盖 `folio.sqlite`、`originals/`、`uploads/`、`derived/` 与运行配置。
