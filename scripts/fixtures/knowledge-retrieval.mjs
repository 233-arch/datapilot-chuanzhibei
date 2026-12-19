const source = "人工编写的合成业务手册，用于固定题集";
const document = (id, title, text, version = "1.0") => ({ id, title, source, version, text });

export const documents = [
  document("retail", "门店月度统计口径", `## 客单价（平均订单金额）
同一订单可能分成多条商品记录。分母使用去重订单编号，分子使用这些订单的有效销售额合计。金额和订单编号必须都有效。

## 总体利润率
分子和分母分别对共同有效的记录求和，用利润合计除以销售额合计。不要平均逐行利润率。销售额合计为零时不输出比率。

## 周期贡献
总金额的本期与基期差额等于各维度分组贡献之和。观察到的变化贡献不能证明因果。两个周期均使用自然日。`),
  document("campus-budget", "校园活动经费报销手册", `## 经费申请（预算申报）
活动负责人需在启动前提前 10 个工作日提交预算申报，经指导老师审批后方可发生费用。申请材料为活动计划、参与规模和明细预算。

## 票据要求
报销提供原始电子发票及付款凭证。发票号码按文本保存，保留前导零。原始电子发票允许归档为 PDF。

## 报销到账
财务审核通过后 7 个工作日内安排汇款，进入收款人已登记的账户，节假日顺延。`),
  document("attendance", "实验课签到与成绩", `## 到课率（出勤率）
到课率使用出席人次除以应到人次。批准的请假从应到人次中扣除，缺失的签到状态需人工确认。

## 补签到
学生应在缺席记录发布后 48 小时内提交校对申请，并提供任课教师确认。超过时限由课程负责人审批。

## 实验成绩
每次实验成绩独立记录，期末汇总取全部实验的算术平均。未提交实验记零分。`),
  document("fulfilment", "仓配服务月报指标", `## SLA 与准时送达
响应时间从工单首次进入队列到首次人工回复。准时送达目标为 98.5%。配送延误使用签收时间减承诺时间，按分钟取整。

## 缺货率（stockout rate）
缺货率按缺货 SKU 天数除以计划在售 SKU 天数计算。促销商品按普通商品纳入统计，停售信息从计划日历读取。

## 包裹尺寸
每个包裹最长边不得超过 80 cm。超过限额需重新包装，重量记录以交接扫描为准。`),
  document("refund-2025", "退款入账口径", `## 净收入与退款
2025 版规定按退货申请日扣减净收入。两次退款分别记账，部分退款只扣本次申请金额。

## 保存期限
退款台账保留三年。审核完成后仅允许财务岗位校正。`, "2025"),
  document("refund-2026", "退款入账口径", `## 净收入与退款
2026 版规定按实际退款到账日扣减净收入。退款失败时不计入净收入扣减。两次退款分别记账。

## 保存期限
退款台账保留五年。归档前需检查单号重复。`, "2026"),
  document("data-qa", "研究数据质量规范", `## 重复行与主键
全列相同的记录属于整行重复。仅订单主键相同要核对是否属于订单明细。人工复查前保留原始记录。

## 缺失率阈值
缺失率高于 0.75% 时触发人工复查。空字符串和未填状态均计为缺失。未知编码不得按零处理。

## 字段类型
报告中应注明金额单位和日期粒度。编码字段按文本读入，Excel 日期转换遵循单元格格式。`),
  document("library", "图书馆预约使用说明", `## 预约取消
无法到场时，读者需要在预约开始前至少 2 小时取消。未取消且逾期签到会记录一次违约。

## 预约额度
普通读者每天可预约 2 个时段。小组研讨室由组长预约，每次使用不得超过 3 小时。

## 夜间闭馆
闭馆时间为 22:30，节假日以当日公告为准。闭馆前半小时停止受理新的入馆预约。`),
];

const passage = (doc, text) => ({ doc, text });
export const questions = [
  { id: "order-average", query: "平均订单金额怎么算？同一订单有两行怎么统计？", expected: [passage("retail", "分母使用去重订单编号")] },
  { id: "margin", query: "计算总体利润率时，是否应该给每行的比率做算术平均？", expected: [passage("retail", "销售额合计为零时不输出比率")] },
  { id: "cause", query: "各分组变化贡献能不能证明因果？", expected: [passage("retail", "变化贡献不能证明因果")] },
  { id: "budget", query: "校园活动预算申报要提前多久？", expected: [passage("campus-budget", "提前 10 个工作日")] },
  { id: "invoice", query: "报销的电子发票可以存成 PDF 吗？", expected: [passage("campus-budget", "原始电子发票允许归档为 PDF")] },
  { id: "payment", query: "审核后几天才能收到报销汇款？", expected: [passage("campus-budget", "7 个工作日内安排汇款")] },
  { id: "attendance", query: "实验课的出勤率里，已经批准的请假怎么处理？", expected: [passage("attendance", "批准的请假从应到人次中扣除")] },
  { id: "makeup", query: "缺席后可以在多少小时之内申请补签到？", expected: [passage("attendance", "48 小时内提交校对申请")] },
  { id: "scores", query: "实验成绩的期末汇总方式是什么？", expected: [passage("attendance", "取全部实验的算术平均")] },
  { id: "decimal", query: "准时送达目标是 ９８．５％ 吗？", expected: [passage("fulfilment", "准时送达目标为 98.5%") ] },
  { id: "en-code", query: "stockout rate SKU", expected: [passage("fulfilment", "缺货 SKU 天数除以计划在售 SKU 天数")] },
  { id: "parcel", query: "包裹最长边最大尺寸是多少？", expected: [passage("fulfilment", "最长边不得超过 80 cm")] },
  { id: "compare-versions", query: "比较 2025 和 2026 版净收入扣减，是用退货申请日还是退款到账日？", expected: [passage("refund-2025", "按退货申请日扣减净收入"), passage("refund-2026", "按实际退款到账日扣减净收入")] },
  { id: "retain-versions", query: "退款台账的保存期限有哪两个版本？", expected: [passage("refund-2025", "退款台账保留三年"), passage("refund-2026", "退款台账保留五年")] },
  { id: "duplicate", query: "订单主键重复算不算整行重复？", expected: [passage("data-qa", "仅订单主键相同要核对是否属于订单明细")] },
  { id: "missing", query: "缺失率阈值是多少？0.75% 触发复查吗？", expected: [passage("data-qa", "高于 0.75% 时触发人工复查")] },
  { id: "cancel-reservation", query: "图书馆预约临时无法到场，取消要提前多久？", expected: [passage("library", "预约开始前至少 2 小时取消")] },
  { id: "rooms", query: "研讨室是由谁预约，每次能用多久？", expected: [passage("library", "小组研讨室由组长预约")] },
  { id: "closing", query: "夜间图书馆几点闭馆？", expected: [passage("library", "闭馆时间为 22:30")] },
  { id: "mars", query: "火星的赤道直径有多少千米？", expected: [] },
  { id: "weather", query: "郑州下周的天气预报与降雪概率", expected: [] },
  { id: "telescope", query: "学校天文台望远镜的主镜口径是多少？", expected: [] },
  { id: "calories", query: "一碗番茄牛肉面的热量是多少？", expected: [] },
];
