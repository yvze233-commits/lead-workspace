# wind7.cn 香港总部数据接收与后台上线交接表

交接日期：2026-11-13。依据当前 D:\Tikthub 源码整理。此文件不含生产凭证。
本次仅交付资料与参考接收端，没有修改香港服务器。客户端此前显示过“已上报”；上线前请检查已有服务，不能当作空服务器覆盖安装。

## 一、交接总表

| 项目 | 交接要求 | 负责人 | 验收证据 |
|---|---|---|---|
| 对外接收地址 | POST https://wind7.cn/lead-ingest，保持地址不变、不得跳转 | 运维 | HTTPS 请求返回 JSON |
| 既有环境盘点 | 检查 DNS、证书、Nginx location、tikhub-hub 服务、8780 监听、现有 hub.db/devices.json | 运维 | 盘点记录及备份路径 |
| 接收服务 | 本包 hub.mjs + sync-protocol.mjs，Node.js 24，监听 127.0.0.1:8780 | 运维 | systemd 状态与本机连通 |
| 设备鉴权 | Authorization: Bearer 凭证，按 deviceId 验证 | 后端/运维 | 错误凭证返回 401 |
| 数据上报 | snapshot + delta，设备版本、幂等、乱序保护 | 后端 | 重复/乱序/断网恢复验收 |
| 防重复触达 | 同一接口处理 reserve-customer、begin-contact、release-customer | 后端 | 两设备同客领取只允许一台 |
| 后台展示 | 接入 wind7 原有登录、角色权限，通过后台服务访问本地数据接口 | wind7 后端/前端 | 未登录不可读取客户数据 |
| 数据保全 | 备份现有 SQLite 与凭证，数据目录独立于代码发布目录 | 运维 | 备份恢复演练 |
| 客户端 | 固定总部 URL；每台电脑独立 deviceId；不复制其他电脑 data 目录 | 客户端维护人 | 两设备独立版本、不覆盖 |
| 交付确认 | 线上入口、后台菜单、部署版本、验收结果、回滚方式 | 项目负责人 | 双方签收 |

## 二、推荐部署结构

运营电脑 → HTTPS wind7.cn/lead-ingest → Nginx → 127.0.0.1:8780/api/ingest → SQLite。
wind7 登录后台 → wind7 后端鉴权 → 本机 GET /api/dashboard → 汇总/分页/展示。

不要把 GET /api/dashboard 或 8780 端口直接开放公网：参考接收端的 GET 接口本身没有登录鉴权。现成 public/hub.html 只是内网参考页面，不是完整生产后台。
不要把接收 Bearer 凭证下发给后台浏览器。后台调用由服务器执行。

目录建议（已有部署以实际路径为准）：
- /opt/tikhub/hub.mjs、sync-protocol.mjs、public/hub.html：接收端代码。
- /opt/tikhub/runtime/bin/node：示例 Node.js 24 可执行路径，须运维验证或调整 unit。
- /var/lib/tikhub-hub/hub.db：新部署数据目录；已有目录须保留原路径或停服务后整体迁移。
- /var/lib/tikhub-hub/devices.json：服务端设备凭证映射，仅服务用户可读。

## 三、上线步骤（运维执行）

1. 检查现有 `systemctl cat tikhub-hub`、`ss -lntp` 和 Nginx 配置，确认数据目录与 Node 路径。
2. 使用 SQLite 在线备份方式备份 hub.db；或停服务后复制数据库及其伴随文件。备份 devices.json；不要输出凭证明文到工单。
3. 保留已有凭证，部署本包代码。缺少服务时再创建专用系统用户 tikhub；不要覆盖已有用户/目录。
4. 新部署创建数据目录并赋予服务用户读写权限。用 devices.example.json 的结构配置凭证。占位值必须替换；生产凭证由双方通过安全渠道交接。
5. 调整并安装 tikhub-hub.service，执行 systemctl daemon-reload、systemctl enable --now tikhub-hub。更新已有服务用 restart，保留原 HUB_DATA_DIR。
6. 把 nginx-location.conf 的 location 合并进现有 wind7.cn 的 HTTPS server，不能替换整个站点配置。nginx -t 通过后 reload。
7. TLS 证书沿用 wind7.cn 有效证书，HTTP 到 HTTPS 的跳转不影响此客户端，因为客户端必须直接配置 HTTPS；HTTPS 接收路由本身不能再重定向。
8. 运行本包测试，再用专用验收设备通过 HTTPS 做全量/增量测试。不要用生产设备发送空数据测试，它会覆盖该设备快照。
9. wind7 开发接入登录后台菜单并完成下列业务验收，随后开放给管理员。

## 四、接口协议

所有 POST 请求均为 application/json，带 Authorization: Bearer <凭证>。
客户端上报检查周期约30秒，无变化不发送，因此 receivedAt 不是在线心跳，不能单凭长时间未更新断言电脑离线。
客户端请求超时15秒，拒绝重定向；接收需在持久化成功后及时返回。正文上限20,000,000字节，Nginx需允许此大小。同步统计异步做，不能阻塞确认。

### 4.1 全量快照

```json
{
  "id":"unique-envelope-id",
  "deviceId":"device-uuid",
  "deviceName":"运营电脑A",
  "revision":1,
  "at":"2026-11-13T02:00:00.000Z",
  "hash":"客户端数据SHA256",
  "mode":"snapshot",
  "data":{
    "events":[],"accounts":[],"executions":[],"collections":[],"calls":[],
    "customers":[],"leads":[],"tasks":[],"followups":[],"notes":[]
  }
}
```

成功必须返回 HTTP 200 `{"acceptedId":"unique-envelope-id"}`，acceptedId 原样对应本次请求 id。不能替换成统一的 code/message 包装。
hash 是客户端变化检测字段，不能代替身份鉴权。参考端按设备 revision 去重：仅高版本覆盖；同版本或旧版本不覆盖，仍返回当前请求的 acceptedId。
全量覆盖的是该设备快照，不得清空其他设备数据。

### 4.2 增量

```json
{
  "id":"next-envelope-id","deviceId":"device-uuid","deviceName":"运营电脑A",
  "revision":2,"baseRevision":1,"mode":"delta","at":"2026-11-13T02:01:00.000Z",
  "patch":{"changes":{"events":[],"accounts":[],"executions":[],"collections":[],"calls":[],"customers":[],"leads":[],"tasks":[],"followups":[],"notes":[]},
           "removed":{"events":[],"accounts":[],"executions":[],"collections":[],"calls":[],"customers":[],"leads":[],"tasks":[],"followups":[],"notes":[]}}
}
```

changes 是记录数组，removed 是记录键数组。十个集合都要提供两个数组，无变化传 []。
customers 的键为 userId，其余集合为 id。更新按键覆盖，删除只针对该设备集合。
新版本增量的 baseRevision 必须等于已存设备 revision；不匹配返回 HTTP409 `{"error":"base revision mismatch"}`，客户端随后准备完整快照恢复。旧/重复版本仍应幂等确认，不重复应用。
切换到多进程或其他数据库时，要在同一事务中完成版本判断、合并、写入；不能先读后无锁覆盖。

### 4.3 客户占用协调（与上报同一URL）

```json
{"action":"reserve-customer","deviceId":"device-uuid","userId":"platform-user-id","operationId":"local-task-id","accountId":"local-account-id"}
```

| action | 语义 | 结果 |
|---|---|---|
| reserve-customer | 发送准备前领取，归属 deviceId + operationId | 空闲可领取；同任务 reserved 重入允许 |
| begin-contact | 标记已经开始尝试提交，状态 attempted | 已占用且属于同任务允许首次进入；已 attempted 拒绝重复 |
| release-customer | 取消尚未尝试发送的占用 | 仅本任务 reserved 可释放；无占用可成功；attempted 不释放 |

成功200 `{"allowed":true}`；冲突409 `{"allowed":false,"error":"明确中文原因"}`；凭证错误401。
不能将所有409简单当成网络失败重试。attempted 包括结果未知，不能定时清空、也不能根据AI猜测未发送而释放。
参考端还会从收到的执行记录恢复已触达占用。多设备竞争必须数据库原子处理；不要用各Web实例自己的内存锁。

## 五、数据字段与后台用途

| 集合 | 关键字段 | 展示/关联 |
|---|---|---|
| leads | id,userId,name,sourceId,content,context,sourcePublishedAt,firstSeenAt,createdAt,feedId,commentId,keyword,collectionId,collectionIds | 原文、背景、采集来源；按userId归并客户 |
| leads.analysis | identity,need,intent,value,evidence,reason,demandType（历史可缺） | 意向与证据；需求类型区分寻找机构/比较课程/费用试听/学习方法/非目标/尚未细分 |
| leads.analysisHistory | 历史判断、时间 | 分析变化记录；注意内嵌数组 |
| customers | userId,stage,ownerAccountId,tags,lostReason,nextFollowAt,updatedAt | 保存的客户附加信息，非完整客户全集 |
| accounts | id,platformId,name,operator | 本机账号id关联；跨设备按platformId识别同一平台账号 |
| tasks | id,leadId,userId,accountId,status,createdAt | 本机跟进归属 |
| executions | id,taskId,leadId,accountId,kind,content,status,finishedAt,verifiedAt,verifiedCommentId | 我方评论正文与发布证据 |
| executions 补充 | verificationClosedAt,verificationReason,aiReview,lastReadAt,lastCommentVisible,lastReadCount,monitorError,error,target,account | 自动审核、未确认结果、读取情况；不要丢弃新增字段 |
| events | id,leadId,taskId,accountId,action,note,source,at,executionId,relatedEventId,responderUserId | 评论回执、成功事件、回复、咨询；部分字段按事件类型出现 |
| collections | id,keyword,status,requests,notes,added,duplicates,skipped,analyzed,valuable,createdAt,finishedAt,campaign | 各轮采集结果，campaign内有targetCount/paused等 |
| followups | id,userId,leadId,reason,content,status,dueAt,note,finishedAt | 客户回复与跟进事项 |
| notes | id,userId,text,at | 客户备注与完成跟进说明 |
| calls | id,scene,success,ms,at,model | AI调用统计，scene含classify/comment/audit/plan/summary等 |

字段缺失需显示“暂未记录”，不能报错或补零冒充真实结果。时间存UTC，展示及“今日”按Asia/Shanghai。
同名用户不能合并。设备内关联以(deviceId,recordId)为边界，避免跨设备本机id误关联。

## 六、wind7 后台页面交付表

| 菜单/区域 | 必须实现 | 统计要求 |
|---|---|---|
| 总部仪表盘 | 今日/近7天/累计、设备/账号筛选、最后接收时间 | 汇总与明细复用同一查询条件 |
| 客户中心 | 去重用户、原话/背景、需求类型、证据、历史判断 | leads.userId并集，不用customers条数；重复来源保留设备归属 |
| 评论与回复 | 对方原话→我方正文→直接回复、发布与读取时间 | 用executionId/relatedEventId关联，不能同帖回复全部算给我方 |
| 任务结果 | 目标、采集新增/重复、分析、成功、缺口、暂停状态 | collections.campaign字段；未上报的详细读取/排除统计暂不展示假值 |
| 账号/关键词对比 | 触达人数、发布条数、回复与咨询人数分别统计 | 不直接将设备小计相加成去重总部总计 |
| 设备接收状态 | revision、最后接收、设备名、数据条数 | 标注“最近数据更新”，不是“在线状态” |
| 异常记录 | 未确认发布、AI未通过、读取失败原因 | 不要求运营把无证据记录手改成成功 |

评论成功只认 status=已核验成功；人工回填事件单列。AI审核通过不等于发布成功。
结果未知/执行器报告成功+verificationClosedAt 表示本轮自动确认结束但未确认成功；不得重发或计成功。
回复去重优先 responderUserId，缺失时取事件leadId对应的userId；有效咨询必须有action=有效咨询及source/note。
客户需求计为明确选机构需demandType在寻找机构/比较课程/费用试听，且value=可跟进、intent为高/中。历史缺字段列为未细分。
同用户跨设备意向冲突保留每条证据与时间，可用最新有效分析作为展示默认，但停止触达/拒绝状态不可被另一设备旧数据自动覆盖。

## 七、当前没有的能力（不要按已实现交付）

- 接收端只保存每设备最新合并快照，不是所有上报版本的永久归档；若要审计回放需另建历史表。
- 总部数据没有回写本机的双向协议，也没有总部派发任务、转交客户的正式接口。
- 接收端没有生产登录、RBAC、分页查询、账单API，wind7后台需实现。
- 不上报TikHub/AI密钥、浏览器Cookie、xsecToken或完整平台回执；总部无法凭这些快照接管浏览器发送。
- 历史url可能不带访问参数，总部“打开笔记”可能受平台登录/签名限制；应同时展示已保存原文，不应承诺链接全部可访问。
- 目前未上报所有后台队列/每日配置/下次重试时间/逐请求时间；无法精确展示总部AI剩余额度、TikHub今日请求和费用。
- _deployment共享凭证兼容现有客户端，但不能隔离每台设备权限。生产优先配置设备独立凭证，并由部署维护人同步客户端；不要单独更换服务端导致全员断连。
- 参考端单进程SQLite的并发协调已测试，但快照与占用写入并非完整跨表事务；如wind7重写或扩容，需加事务与唯一约束及集成测试。

## 八、上线验收清单

| 测试 | 通过标准 |
|---|---|
| 错误凭证 | 401，无写入 |
| 专用验收设备全量rev1 | 200且acceptedId一致；后台看到该设备数据 |
| 相同请求重发 | 不重复计数 |
| rev2增量新增/更新/删除 | 仅更新指定设备指定键 |
| 基线不符 | 409，客户端下一轮完整快照后恢复 |
| 旧版本乱序到达 | 不覆盖新版本，确认响应正确 |
| 两设备相同userId | 总客户数1，原文/互动保留各自来源 |
| 两设备争抢领取 | 一台200、一台409 |
| begin后release/再次begin | 409，不重复发送 |
| 后台访问 | 未登录不能读取数据；公网8780不开放 |
| 证据一致 | 汇总成功条数等于已核验明细，未知不计成功 |
| 服务重启 | 数据、revision、占用均保留 |
| 断网重连 | 客户端保留数据，恢复后上报成功 |
| 备份恢复 | 测试恢复后的设备版本与客户占用一致 |

验收时禁用专用验收设备的真实发送；使用fake-user等专用测试ID，不给真实客户发评论。
本包附snapshot/delta示例与Node测试；示例均不包含生产数据/密钥。

## 九、对方需回填的交接结果

| 回填项 | 内容 |
|---|---|
| 接收接口负责人/联系方式 | 待填 |
| 运维负责人 | 待填 |
| wind7后台菜单URL | 待填 |
| 部署目录与数据目录 | 待填 |
| Node路径及版本 | 待填 |
| 服务名称与部署日期 | 待填 |
| 凭证保管人/安全交付方式 | 待填，不填密钥本身 |
| 数据备份位置/周期/保留天数 | 待填 |
| 已通过/未通过验收项 | 待填 |
| 回滚版本及操作人 | 待填 |

建议交付顺序：保留兼容接收接口 → 接入后台只读查询与权限 → 仪表盘/客户/互动展示 → 备份告警 → 再另立双向同步需求。
