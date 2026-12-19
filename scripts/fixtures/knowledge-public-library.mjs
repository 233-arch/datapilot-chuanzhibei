const doc = (id, title, version, url, text) => ({ id, title, version, source: url, text });
const root = "https://lib.henau.edu.cn/web/Contents";

// Brief, manually written notes from dated public pages. Section labels are the evaluation targets.
export const libraryDocuments = [
  doc("henau-borrow", "河南农业大学图书馆图书出借规则（摘要）", "2021-11-25", `${root}/SingleDetail?id=0d4e38be-a259-42ba-afc6-3b38ef551a8d`, `## 续借期限
中文图书可续借一次。续借期间为90天，从办理续借当天计算。外文书刊及已经逾期的图书不接受续借。

## 续借操作
可到自助借书机办理。在线办理可进入图书馆网站的个人借阅栏目，或通过手机移动图书馆操作。

## 新生借书权限
通过图书馆新生入馆教育测试后，系统自动开通借书权限。借阅用的校园一卡通由本人使用。`),
  doc("henau-alumni", "河南农业大学图书馆校友入馆须知（摘要）", "2023-09-15", `${root}/detail?id=540fed23-1895-4d07-9933-7952d3b703e2`, `## 校友入馆凭证
校友凭自己的实体或电子校友卡及身份证在入口登记。同行亲友也要用身份证办理入馆登记。

## 校友可用服务
回校校友可以入馆参观和在馆查阅资料。网上座位预约及把图书借出馆的服务面向在校师生。

## 校友团队参观
校友集体来馆应提前与馆方联系预约。馆方可根据需要提供参观讲解。`),
  doc("henau-summer", "河南农业大学图书馆2026年暑期开馆通知（摘要）", "2026-07-03", `${root}/detail?id=e0153bd4-1f2e-42e7-a130-e8d2f5585de6`, `## 2026年暑期开放时间
该年度暑假自7月6日至8月28日。暑期开放时段为08:00至22:00。

## 文化路校区暑期自习
文化路图书馆开放201和301两个自主学习空间。

## 暑期借还书服务
到龙子湖校区的一楼读者服务台，或到开放区域使用自助借还设备。

## 暑期电子资源
电子资源全天24小时可用。`),
  doc("henau-entry", "河南农业大学图书馆读者入馆须知（摘要）", "2021-11-25", `${root}/SingleDetail?id=e8a35675-d30f-4ff7-ad5f-52bdb5d739d8`, `## 读者入馆与校园卡补办
普通读者刷自己的一卡通入馆。一卡通遗失后的挂失和补卡由学校一卡通中心办理。

## 馆内饮食
请勿将食品带入馆内，并保持馆内安静、整洁。

## 阅览席位
馆内禁止占位。离开阅览室时请带走个人物品；工作人员可以清理占位物品。`),
];

const target = (doc, section) => ({ doc, section });
export const libraryQuestions = [
  { id: "renewal-and-alumni-seat", parts: [
    ["中文图书续借期从哪天计算？", target("henau-borrow", "续借期限")],
    ["校友能预约图书馆座位吗？", target("henau-alumni", "校友可用服务")],
  ] },
  { id: "online-renewal-and-hours", parts: [
    ["网上续借要去哪里操作？", target("henau-borrow", "续借操作")],
    ["2026年暑假图书馆晚上几点关门？", target("henau-summer", "2026年暑期开放时间")],
  ] },
  { id: "borrow-permission-and-proof", parts: [
    ["新生怎么获得图书馆借阅权限？", target("henau-borrow", "新生借书权限")],
    ["校友入馆要出示什么证件？", target("henau-alumni", "校友入馆凭证")],
  ] },
  { id: "entry-and-foreign-books", parts: [
    ["普通读者入馆要带哪张校园卡？", target("henau-entry", "读者入馆与校园卡补办")],
    ["外文图书还能续借吗？", target("henau-borrow", "续借期限")],
  ] },
  { id: "group-and-rooms", parts: [
    ["校友团体参观图书馆需要提前预约吗？", target("henau-alumni", "校友团队参观")],
    ["2026年暑假文化路校区有哪些自习空间开放？", target("henau-summer", "文化路校区暑期自习")],
  ] },
  { id: "seats-and-returns", parts: [
    ["可以拿书包在阅览室占位吗？", target("henau-entry", "阅览席位")],
    ["暑假到哪个校区的读者服务台还书？", target("henau-summer", "暑期借还书服务")],
  ] },
  { id: "food-and-unlisted-phone", parts: [
    ["我可以带吃的进馆吗？", target("henau-entry", "馆内饮食")],
    ["图书馆暑期空调维修联系电话后四位是多少？", null],
  ] },
  { id: "digital-and-unlisted-service", parts: [
    ["暑期图书馆电子资源每天开放多久？", target("henau-summer", "暑期电子资源")],
    ["暑期打印服务要交多少元？", null],
  ] },
  { id: "guest-and-alumni-card", parts: [
    ["校友同行的亲友要怎么登记入馆？", target("henau-alumni", "校友入馆凭证")],
    ["校友可以用电子校友卡吗？", target("henau-alumni", "校友入馆凭证")],
    ["到图书馆学习可以带食品吗？", target("henau-entry", "馆内饮食")],
  ] },
  { id: "card-loss-and-info", parts: [
    ["入馆用的一卡通丢了要去哪里补办？", target("henau-entry", "读者入馆与校园卡补办")],
    ["2026年暑假图书馆晚上几点闭馆？", target("henau-summer", "2026年暑期开放时间")],
    ["暑假能全天查电子资源吗？", target("henau-summer", "暑期电子资源")],
  ] },
];
