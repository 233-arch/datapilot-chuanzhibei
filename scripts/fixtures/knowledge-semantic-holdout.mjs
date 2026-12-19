const doc = (id, title, text, version = "1.0") => ({ id, title, text, version, source: "人工编写的独立合成评估场景" });

export const holdoutDocuments = [
  doc("lab", "实验器材借用规则", `## 归还时限
借出的仪器应在借出后五个工作日内交还。当天未归还的仪器继续计入借用数量。

## 返还检查
管理员现场检查设备外观及配件清单。配件缺失时，双方共同记录后再确认返还。

## 延期申请
在归还日的前一天下午六点前向实验中心提交延期申请。每台设备只允许续借一次。`),
  doc("warehouse", "补货和调拨操作手册", `## 安全库存
现有可售数低于安全库存时触发补货提醒。已下采购单但未收货的数量不计入现有可售数。

## 门店调拨
在系统里确认调出后，接收门店须核对箱内货号与数量。到货验收后的数量才计入接收门店库存。

## 废损处理
过期品不能重新上架，保留照片与批号，由值班主管确认后下账。`),
  doc("placement", "实践岗位申请说明", `## 候补安排
已获录取名额的同学退出后，按候补名单顺序递补，不需要重新评审材料。

## 回执确认
收到录取通知后须在两个自然日内提交回执。到期无回执视为放弃岗位。

## 导师分配
学院按岗位方向统一分配校内导师。导师联系方式在分配完成后向学生本人提供。`),
  doc("survey", "问卷数据汇总规则", `## 作答时长
完成时长用提交时间减首次打开时间计算。小于三十秒的问卷标记为人工复核。

## 有效率
分母为收到的全部问卷数，分子为通过质检的问卷数。同一受访者的多次提交保留第一份。

## 开放题编码
自由文本先由两位同学分别编码，意见不一致的条目由第三人复核。`),
];

const question = (id, query, doc, text) => ({ id, query, expected: doc ? [{ doc, text }] : [] });

export const holdoutQuestions = [
  question("equipment-duration", "拿走设备以后，可以在手上留几天？", "lab", "五个工作日内交还"),
  question("equipment-extension", "机器还想多用几天，什么时候之前和中心说一声？", "lab", "归还日的前一天下午六点前"),
  question("equipment-parts", "把机器送回去时发现少了附件，能直接办完手续吗？", "lab", "双方共同记录后再确认返还"),
  question("order-stock", "货已经订了但卡车还没到，这部分东西现在能算进店里能卖的货吗？", "warehouse", "已下采购单但未收货的数量不计入现有可售数"),
  question("transfer-counting", "从另一家店拿来的货，签收前能加进我们店的存量吗？", "warehouse", "到货验收后的数量才计入接收门店库存"),
  question("expired-inventory", "到了保质期的东西要清掉，谁来确认做账？", "warehouse", "由值班主管确认后下账"),
  question("placement-acceptance", "拿到岗位 offer 以后多久不给答复会失去位置？", "placement", "两个自然日内提交回执"),
  question("placement-waitlist", "有个人不去了，空出来的位置还会再审一次材料吗？", "placement", "按候补名单顺序递补"),
  question("survey-fast", "有人把表飞快填完，多少秒以内需要同学再看一次？", "survey", "小于三十秒的问卷标记为人工复核"),
  question("survey-text-review", "解释受访者的长句时两个标注员理解不同，交给谁处理？", "survey", "由第三人复核"),
  question("equipment-refund", "借设备交的押金多长时间退还？"),
  question("equipment-late-fee", "器材迟交一天罚多少元？"),
  question("transfer-distance", "哪些门店距离超出三十公里以后不能调货？"),
  question("expired-billing", "清理过期库存要不要开增值税专用发票？"),
  question("placement-phone", "给我分配的实习导师电话号码后四位是多少？"),
  question("survey-storage", "这些问卷原件需要留存几年才能销毁？"),
  question("survey-distribution", "同一个手机号一天最多收到几次调查邀请？"),
  question("electric-train", "早晨六点最先到郑州东站的高铁是哪个车次？"),
];
