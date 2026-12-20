# Task Sprite 本机联调

当前产品副本使用独立的 Docker 项目 `task-sprite-local`。原模板与其他项目容器不变。

- 接口：`http://127.0.0.1:3102`，健康检查 `/health`。
- PostgreSQL：`127.0.0.1:5434`，业务库 `task_sprite`，测试库 `task_sprite_test`。
- 数据在 Docker 命名卷 `task-sprite-local_task_sprite_pg_data` 中保存。普通停止、重启及电脑关机不删除该卷。
- 本地服务端配置放在项目根目录 `.env.local`，已被版本控制与 Docker 构建上下文排除。首次配置参考根目录 `.env.local.example`，微信和 OSS 配置可从原模板的私有服务端环境文件复制；JWT 与数据库凭据使用此产品独立值。

## 启动

在项目根目录执行 `pnpm dev:local`。该命令构建接口镜像、启动数据库、运行追加迁移，再启动接口并等待健康检查。公开基础镜像使用临时匿名 Docker 配置拉取，避免本机凭据助手阻塞；原 Docker 登录配置不变。

小程序 `apps/miniapp/.env` 使用：

```dotenv
TARO_APP_API_BASE_URL=http://127.0.0.1:3102
TARO_APP_DEMO_PAYMENTS_ENABLED=false
```

执行 `pnpm --filter @template/miniapp build` 后，在微信开发者工具编译现有 `apps/miniapp/dist` 项目。本机私有项目配置关闭合法域名检查；正式配置示例继续开启。

微信登录链路保持模板实现：`wx.login` 获取临时 code → 本地接口 `/auth/wechat` 使用服务端 AppSecret 换取 OpenID → 按 OpenID 创建或找到数据库用户 → 签发登录态 → 输入统一授权码 → 按授权码工作区读取和同步任务。小程序不占电脑名额，每码默认允许三台电脑激活。桌宠首次仍需主动开启上传，此后任务变更立即同步；在线端通过云端通知接收变化，小程序回到前台或网络恢复时自动补齐，无需日常手动同步。客户端不保存 AppSecret，也不信任客户端自报的 OpenID。

本地数据库与线上数据独立，第一次登录为空是正常状态。开发者工具在本机使用回环地址；手机真机需要另行配置电脑的局域网地址及访问条件。

## 停止与发布

普通停止可执行 `docker compose --env-file .env.local -f docker/local/compose.yaml stop`。恢复运行继续执行 `pnpm dev:local`。不要删除数据卷来“修复”启动问题。

发布前显式将 `TARO_APP_API_BASE_URL` 设为已部署的 HTTPS 地址，再重新构建。生产部署仍使用 `docker/compose.yaml` 与 `docker/production/`，本地配置不用于发布。

## 验证边界

真实微信登录已在本机业务库验证成功，未请求手机号。统一授权实现与验收见 [实施清单](../../docs/task-sprite/plans/2026-11-14-unified-authorization.md)。测试使用独立数据库；不把测试中签发的模拟登录态当作真实微信登录。

桌宠使用项目内 `.tooling/rustup/toolchains/stable-aarch64-apple-darwin/bin` 中的 Rust/Cargo。开发构建连接本机3102端口，发布构建连接正式域名。构建产物不会自动替换正在运行的旧版应用。

完整测试授权码只保存在根目录 `.local/` 私有文件中，该目录已排除出版本控制和镜像上下文。不要把本机生成的码描述为线上有效；公司服务器部署与授权记录迁移应单独完成。
