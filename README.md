# LobeHub 稳定上下文 / LobeHub Stable Context

> **本轮变更尚未在运行宿主验收。** 2026 年 11 月 8 日的宿主验收记录见 [`docs/acceptance.md`](docs/acceptance.md)，适用于当时注明的代码快照。

## 功能

LobeHub 稳定上下文是 Magpie 请求过滤插件。它提供四个互不依赖的开关：移除日期行、移除 Topic Title 行、用固定查询说明替换 `<available_agents>` 列表、用固定查询说明替换 `<agent_documents_index>` 实时清单。日期和标题开关默认开启；助手列表与文档索引开关默认关闭。文档索引提示保留原标签和原消息位置，不移动消息、不更改角色或工具调用与结果的配对。

文档提示会指导 agent 在 Agent Documents 工具可用时，分别用 `listDocuments(scope="currentTopic")` 查询当前话题关联的文档、用 `listDocuments(scope="agent")` 查询当前 agent 的文档；`titleContains` 可选，用于按标题筛选。再用 `readDocument` 和查询结果中的 `id` 读取内容。原清单中的标题、大小、更新时间、顺序及增删变化会被固定文本取代；需要文档时由 agent 额外执行查询。

## 来源范围

插件只处理能够从 system/developer 中的可信 LobeHub 平台提示结构识别出的请求，并在配置、统计和 Debug 副作用前执行来源判断。判断依据是提示内容兼容识别，不是身份认证：缺少平台标记的真实 LobeHub 请求可能被跳过；用户也可能在普通首条消息中伪造完整环境文本，因此这不是安全边界。明确识别为其他客户端的请求会被跳过，来源不明的请求保持原样。

## 统计与调试

本地统计分别记录日期/标题删除行、助手列表替换块、文档索引命中请求与替换块，以及总处理/命中请求。整块替换计为替换块，不会混入“删除行”。文档索引相关统计从该功能启用后开始，无法拆分历史累计值。SQLite 当前 schema 3 会为 schema 1/2 的数据库增加新分类列并保留既有累计总数；新类别计数从零开始。

可选 Debug 日志只记录受限的编辑摘要，沿用脱敏、字段白名单、文本限长和日志容量上限；不会保存原始请求全文。页面预览通过本地只读日志接口显示支持的编辑类型。

## 配置与兼容

设置文件与统计数据库保存在原有插件数据目录中。内部插件标识、存储目录、Debug 文件名前缀及 `sessionDateFilterPort` 选项名保持兼容，默认端口仍为 `3479`。设置读取兼容旧两键、三键和当前四键格式，缺失的旧开关默认为关闭；跨进程配置通过文件轮询同步。

可使用 `npm test` 运行离线验证。打包后可将 tarball 解压到独立目录，再从该插件目录加载：

```sh
npm pack
mkdir -p /path/to/lobehub-plugin-stable-context
tar -xzf lobehub-plugin-stable-context-0.1.0.tgz -C /path/to/lobehub-plugin-stable-context --strip-components=1
```

安装包名为 `lobehub-plugin-stable-context`。重命名保留既有内部插件标识和 `session-date-filter` 数据目录，并继续使用 `sessionDateFilterPort` 端口选项（默认 `3479`），以兼容已有设置、统计和 Debug 文件。
