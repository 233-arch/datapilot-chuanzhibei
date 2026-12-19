// Additional synthetic regression cases written after the existing suite was evaluated.
// This set is not an independently administered blind test.
const source = "人工编写的合成业务资料";
export const sprintDocuments = [
  { id: "club", title: "社团物资领用办法", version: "1", source, text: `## 登记
领取活动用具时填写领用登记表，注明活动名称与领用数量。
## 归还
活动结束后三个工作日内归还借出用具。耗材无需退回。
## 破损
发现损坏的用具时先拍照，由物资负责人登记破损情况。` },
  { id: "expense", title: "差旅核验指引", version: "1", source, text: `## 住宿凭证
住宿报销需要住宿发票和入住明细。
## 交通
同一段旅程只能登记一次实际交通支出。
## 复核
金额差额绝对值超过 0.01 元时列为待复核。` },
  { id: "workshop", title: "课程工坊管理规定", version: "1", source, text: `## 名额
每位学生最多预约两次实训工坊。
## 迟到
迟到十五分钟以上的学生须联系值班教师确认是否可以进入。
## 设备
工坊门口公用工具箱的钥匙由值班教师保管。` },
];

const test = (id, query, doc, text) => ({ id, query, expected: doc ? [{ doc, text }] : [] });
export const sprintQuestions = [
  test("club-register", "领用活动用具时登记哪些信息？", "club", "注明活动名称与领用数量"),
  test("club-deadline", "办完活动后多久还借的东西？", "club", "三个工作日内归还"),
  test("club-damage", "发现用具已经损坏，谁负责登记？", "club", "由物资负责人登记破损情况"),
  test("expense-hotel", "住宿报销需要什么凭证？", "expense", "住宿发票和入住明细"),
  test("expense-repeat", "一段旅程的交通费可以重复记账吗？", "expense", "只能登记一次实际交通支出"),
  test("expense-threshold", "复核时的金额差额阈值是多少元？", "expense", "超过 0.01 元时列为待复核"),
  test("workshop-limit", "每个学生能约几次实训工坊？", "workshop", "最多预约两次"),
  test("workshop-key", "工坊工具箱钥匙由谁保管？", "workshop", "由值班教师保管"),
  test("club-fee", "社团用具押金是多少元？"),
  test("expense-phone", "差旅核验联系电话后四位是什么？"),
  test("workshop-distance", "距离超过五公里的学生可以预约工坊吗？"),
  test("club-storage", "领用记录必须留存多少年才能销毁？"),
];
