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

## 离线缓存前缀诊断

统计页的“离线缓存诊断”允许手动粘贴或导入两份已脱敏 JSON。它不会抓取请求，也不依据时间自动配对；请手动确认两份样本来自同一会话。可用的最小输入如下（两边都要提供各自的绝对 cache read token 数；显式 `0` 与缺失不同）：

```json
{
  "protocol": "chat",
  "body": { "messages": [{ "role": "user", "content": "A non-empty request" }] },
  "sessionId": "my-manually-matched-session",
  "topicId": "tpc_abcdef123456",
  "usage": { "cache_read_input_tokens": 226300 }
}
```

将新样本的 `body` 换成下一次完整请求，并填入它自己的绝对 cache read 值。也支持 `responses`、`anthropic`、`gemini` 协议，以及 `{ "protocol", "body", "usage", "metadata" }` 包装；常见 cache read 字段包括 `cacheRead`、`cached_tokens`、`prompt_tokens_details.cached_tokens` 和 `cache_read_input_tokens`。原始请求文件可直接导入；如果未包含 cache read，可在每份文件对应的独立输入框手动填入绝对 token 数。直接粘贴原始 body 时，结构必须能唯一识别协议。body 必须包含合法、非空的协议输入和可比较文本；空对象、空消息、仅引用的输入会给出证据不足。JSON 文件按单份 2 MiB、JSON 结构深度 32、节点数 50,000 限制；双样本 API 请求不超过 4 MiB。

LobeHub 的 `{ "protocol": "chat", "contextEngine": { "output": [...] } }` trace 也可查看；其中可见变化会定位到消息路径和文本 offset，并标明只观测到 `contextEngine.output`，但不能据此判定完整前缀或上游因素。缺少必需字段、截断样本、协议不明、已知其他客户端、明确的话题/会话标识冲突，都会让结论降为证据不足或拒绝配对。未提供 session/topic 标识时，界面只把用户手动选择视为配对依据；它不会猜测关联。

Trace 只在两侧均提供 `contextEngine.inputRefs` 白名单引用时，显示 `agentDocuments` 或 `planTodo` 的固定变化线索，不保留引用 ID；这类线索仍属证据不足。

“前缀变化”优先于缓存计数解释。只有两份完整、可比请求前缀一致或仅有尾部追加，且绝对 cache read 数下降时，才记为低优先级“疑似上游因素”；模型、温度、流式等其他请求参数变化会单独列为未知因素并阻止上游归因。缓存命中比例变化不参与判定，尾部追加也不视为前缀回退。比较按协议先检查工具/系统提示，再按顺序检查消息或内容数组；对象键排列变化不算请求变化。文本差异显示 UTF-16 offset 和结构路径；角色、工具字段及其他非文本变化会标为结构差异。对已识别的 LobeHub 请求，页面通过真实 `isLobeHubRequest` 与 `filterRequest` 分别模拟当前过滤设置及临时启用建议开关的结果，不写入实时设置；建议开关必须对应到过滤器实际产生的编辑范围，模拟还会显示处理后的首个剩余差异位置。

历史分为问题/待排查与正常两个保留队列：前缀变化、疑似上游、证据不足最多保留 50 条，正常（无回退）最多保留 50 条，总计最多 100 条。每类保留最新记录；总上限较小时问题记录优先。历史仍按前缀变化、疑似上游、证据不足、无回退的优先级分组，保存固定白名单摘要（类别、协议、差异位置/offset、计数差值、建议开关等），保存于插件数据目录 `session-date-filter/cache-diagnoses.json`，由本机认证服务读写；样本正文、文件名、路径和原始用户值不会写入历史。摘要 ID 和时间戳在重启后保留；写入失败不会发布未持久化记录，修复存储后可重试。摘要本身仍反映用户触发的诊断元数据。
