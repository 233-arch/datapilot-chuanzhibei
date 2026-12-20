"""Build and score an offline, synthetic A/B reimbursement trial."""
import argparse
import csv
import hashlib
import json
import math
import random
import re
import statistics
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

PHASE_INITIAL = "初版"
PHASE_RETEST = "复验"
INITIAL_LABELS = {"字段有差异", "仅基准表有", "仅对照表有", "匹配键重复", "字段无法核对", "匹配键缺失"}
RETEST_LABELS = {"已修正", "仍需核对", "新增问题", "新版未见", "需单独核对"}
EVIDENCE = ("基准记录序号", "初版记录序号", "新版记录序号")
FINDING_COLUMNS = ("阶段", "编号", "结论", *EVIDENCE)
TIMING_COLUMNS = ("代号", "次序", "工具", "材料", "初版秒数", "复验秒数", "初版完成", "复验完成",
                  "提示次数", "交接成功", "结果文件", "初版导出文件", "复验导出文件", "卡住的位置")
FILENAMES = ("01_报销登记.csv", "02_付款流水_初版.csv", "03_付款流水_修订版.csv")
ORDERS = (
    (("Excel", "A"), ("DataPilot", "B")),
    (("DataPilot", "A"), ("Excel", "B")),
    (("Excel", "B"), ("DataPilot", "A")),
    (("DataPilot", "B"), ("Excel", "A")),
)


def csv_write(path, headings, rows):
    with path.open("w", encoding="utf-8-sig", newline="") as output:
        writer = csv.writer(output)
        writer.writerow(headings)
        writer.writerows(rows)


def csv_read(path, required):
    with Path(path).open(encoding="utf-8-sig", newline="") as source:
        reader = csv.DictReader(source, strict=True)
        if not reader.fieldnames or not set(required) <= set(reader.fieldnames):
            raise ValueError(f"{Path(path).name} 缺少字段 {'、'.join(sorted(set(required) - set(reader.fieldnames or [])))}")
        if len(reader.fieldnames) != len(set(reader.fieldnames)):
            raise ValueError(f"{Path(path).name} 包含重复表头")
        for index, row in enumerate(reader, 2):
            if None in row or None in row.values():
                raise ValueError(f"{Path(path).name} 第 {index} 行列数异常")
            if any(value.strip() for value in row.values()):
                yield index, {name: value.strip() for name, value in row.items()}


def make_case(set_name, participant_dir):
    rng = random.Random({"A": 5801, "B": 9017}[set_name])
    groups = ("志愿活动", "读书交流", "活动物料", "文艺排练", "体育训练")
    ids = rng.sample(range(1000, 9000), 98)
    keys = [f"{set_name}-BX-{number}" for number in ids]
    [short, over, unpaid, duplicate, missing_amount, threshold, vanished, normal_tolerance,
     *_, extra_old, extra_new] = keys
    claims = {key: rng.randrange(1600, 86000) for key in keys[:-2]}
    base = [(key, amount, groups[i % len(groups)], 1 + i % 24)
            for i, (key, amount) in enumerate(claims.items())]
    v1 = {key: [amount] for key, amount in claims.items()}
    v2 = {key: [amount] for key, amount in claims.items()}
    v1[short] = [claims[short] - 1675]
    v1[over], v2[over] = [claims[over] + 420], [claims[over] + 125]
    v1.pop(unpaid)
    v1[duplicate] = [claims[duplicate], claims[duplicate]]
    v1[missing_amount], v2[missing_amount] = [None], [None]
    v1[threshold], v2[threshold] = [claims[threshold] - 50], [claims[threshold] - 51]
    v1[normal_tolerance], v2[normal_tolerance] = [claims[normal_tolerance] + 49], [claims[normal_tolerance] + 50]
    v2.pop(vanished)
    v1[extra_old], v2[extra_new] = [13533], [21200]
    early = [(key, amount, "活动报销", 1 + i % 24)
             for i, (key, amounts) in enumerate(v1.items()) for amount in amounts]
    revised = [(key, amount, "活动报销", 1 + i % 24)
               for i, (key, amounts) in enumerate(v2.items()) for amount in amounts]
    for records in (base, early, revised):
        rng.shuffle(records)

    def format_records(records):
        month = "11" if set_name == "A" else "12"
        return [(key, "" if cents is None else f"{cents // 100}.{cents % 100:02}",
                 label, f"2026-{month}-{day:02}") for key, cents, label, day in records]

    participant_dir.mkdir(parents=True, exist_ok=True)
    for name, header, records in zip(FILENAMES, [
        ("报销编号", "申报金额（元）", "经费用途", "登记日期"),
        ("业务编号", "实付金额（元）", "付款摘要", "支付日期"),
        ("业务编号", "实付金额（元）", "付款摘要", "支付日期"),
    ], [base, early, revised]):
        csv_write(participant_dir / name, header, format_records(records))

    # The classifications below are fixed before the product runs. Only the
    # source row numbers are collected from the shuffled input order.
    initial = {
        short: "字段有差异", over: "字段有差异", unpaid: "仅基准表有",
        duplicate: "匹配键重复", missing_amount: "字段无法核对", extra_old: "仅对照表有",
    }
    follow_up = {
        short: "已修正", over: "仍需核对", unpaid: "已修正",
        duplicate: "需单独核对", missing_amount: "仍需核对", extra_old: "新版未见",
        threshold: "新增问题", vanished: "新增问题", extra_new: "新增问题",
    }

    def locators(rows, key):
        return [i for i, row in enumerate(rows, 1) if row[0] == key]

    findings = []
    for phase, expected in [(PHASE_INITIAL, initial), (PHASE_RETEST, follow_up)]:
        for key, status in sorted(expected.items()):
            findings.append({
                "阶段": phase, "编号": key, "结论": status,
                EVIDENCE[0]: locators(base, key), EVIDENCE[1]: locators(early, key),
                EVIDENCE[2]: locators(revised, key) if phase == PHASE_RETEST else [],
            })
    return {
        "format": "datapilot-campus-reconcile-trial-v1", "dataKind": "合成校园活动台账",
        "set": set_name, "tolerance": "0.50", "basis": "按编号一对一，金额差额绝对值≤0.50元通过",
        "files": {name: {
            "rows": len(records), "sha256": hashlib.sha256((participant_dir / name).read_bytes()).hexdigest(),
        } for name, records in zip(FILENAMES, [base, early, revised])},
        "findings": findings,
    }


def dump(path, content):
    path.write_text(json.dumps(content, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def write_zip(folder, output, members):
    with ZipFile(output, "w", ZIP_DEFLATED) as bundle:
        for relative in sorted(members):
            bundle.write(folder / relative, Path(folder.name) / relative)
    with ZipFile(output) as bundle:
        if bundle.testzip() is not None:
            raise ValueError(f"{output.name} 压缩校验失败")


def generate(target):
    target = Path(target)
    participant = target / "参与者材料"
    host = target / "主持人材料"
    participant.mkdir(parents=True, exist_ok=True)
    host.mkdir(parents=True, exist_ok=True)
    for form in "AB":
        key = make_case(form, participant / form)
        dump(host / f"{form}_答案.json", key)
    csv_write(participant / "结果填写模板.csv", FINDING_COLUMNS, [])
    csv_write(host / "试用计时记录模板.csv", TIMING_COLUMNS, [])
    csv_write(host / "四组轮换安排.csv", ["组次", "先用工具", "先用材料", "后用工具", "后用材料"], (
        (index, *first, *second) for index, (first, second) in enumerate(ORDERS, 1)
    ))
    reference = Path(__file__).resolve().parents[1] / "docs" / "校园对账试用"
    for folder, name in ((participant, "参与者说明.md"), (host, "主持人说明.md")):
        (folder / name).write_bytes((reference / name).read_bytes())
    (host / "试用计时器.html").write_bytes((reference / "试用计时器.html").read_bytes())
    (host / "评分工具.py").write_bytes(Path(__file__).read_bytes())
    write_zip(participant, target / "校园对账_参与者材料.zip",
              ["参与者说明.md", "结果填写模板.csv", *(f"{form}/{name}" for form in "AB" for name in FILENAMES)])
    write_zip(host, target / "校园对账_主持人材料.zip",
              ["主持人说明.md", "试用计时器.html", "试用计时记录模板.csv", "四组轮换安排.csv", "评分工具.py", "A_答案.json", "B_答案.json"])


def position_numbers(value):
    if not value:
        return []
    numbers = re.split(r"[、,，\s]+", value)
    if any(not number.isascii() or not number.isdigit() or int(number) < 1 for number in numbers):
        raise ValueError(f"记录序号格式有误 {value}")
    return sorted(set(map(int, numbers)))


def validate_finding(finding, where):
    phase, code, label = (finding[name] for name in FINDING_COLUMNS[:3])
    labels = INITIAL_LABELS if phase == PHASE_INITIAL else RETEST_LABELS if phase == PHASE_RETEST else set()
    if not labels or not code or label not in labels:
        raise ValueError(f"{where} 的阶段、编号或结论有误")
    if phase == PHASE_INITIAL and finding[EVIDENCE[2]]:
        raise ValueError(f"{where} 的初版结论不能引用新版记录")
    return finding


def unified_findings(path):
    return [validate_finding({
        **{key: row[key] for key in FINDING_COLUMNS[:3]},
        **{key: position_numbers(row[key]) for key in EVIDENCE},
    }, f"{Path(path).name} 第{index}行") for index, row in csv_read(path, FINDING_COLUMNS)]


def datapilot_findings(initial_path, retest_path):
    findings = []
    initial_key = "键1 报销编号 ↔ 业务编号"
    for index, row in csv_read(initial_path, ["结果", initial_key, "基准记录序号", "对照记录序号"]):
        if row["结果"] == "通过核对":
            continue
        findings.append(validate_finding({
            "阶段": PHASE_INITIAL, "编号": row[initial_key], "结论": row["结果"],
            EVIDENCE[0]: position_numbers(row["基准记录序号"]), EVIDENCE[1]: position_numbers(row["对照记录序号"]), EVIDENCE[2]: [],
        }, f"{Path(initial_path).name} 第{index}行"))
    for index, row in csv_read(retest_path, ["复验结论", "键1", "基准行", "原对照行", "新版对照行"]):
        findings.append(validate_finding({
            "阶段": PHASE_RETEST, "编号": row["键1"], "结论": row["复验结论"],
            **{key: position_numbers(row[column]) for key, column in zip(EVIDENCE, ["基准行", "原对照行", "新版对照行"])},
        }, f"{Path(retest_path).name} 第{index}行"))
    return findings


def indexed_findings(findings):
    known = {}
    for finding in findings:
        key = (finding["阶段"], finding["编号"])
        if key in known:
            raise ValueError(f"{key[0]}重复记录编号 {key[1]}，请合并同编号的来源行")
        known[key] = finding
    return known


def compute_score(key, findings):
    expected, submitted = indexed_findings(key["findings"]), indexed_findings(findings)
    report = {}
    for phase in (PHASE_INITIAL, PHASE_RETEST):
        correct, missed, wrong, bad_sources = [], [], [], []
        for (stage, code), goal in expected.items():
            if stage != phase:
                continue
            actual = submitted.get((phase, code))
            if actual is None:
                missed.append(code)
            elif actual["结论"] != goal["结论"]:
                wrong.append({"编号": code, "expected": goal["结论"], "actual": actual["结论"]})
            else:
                correct.append(code)
                if any(actual[label] != goal[label] for label in EVIDENCE):
                    bad_sources.append(code)
        false = [code for stage, code in submitted if stage == phase and (stage, code) not in expected]
        hits, fp, fn = len(correct), len(false) + len(wrong), len(missed) + len(wrong)
        report[phase] = {
            "hits": hits, "falsePositivesIncludingWrongLabels": fp, "missesIncludingWrongLabels": fn,
            "precision": round(hits / (hits + fp), 4) if hits + fp else None,
            "recall": round(hits / (hits + fn), 4) if hits + fn else None,
            "evidencePass": hits - len(bad_sources), "evidenceChecked": hits,
            "missingIds": missed, "unexpectedIds": false, "wrongLabels": wrong, "wrongSourceIds": bad_sources,
        }
    return {"dataKind": key["dataKind"], "set": key["set"], "stages": report}


def read_answer(path):
    result = json.loads(Path(path).read_text(encoding="utf-8-sig"))
    if result["format"] != "datapilot-campus-reconcile-trial-v1":
        raise ValueError("当前评分工具需要双方共同确认的 v1 答案文件")
    return result


def seconds(value, field):
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]{1,2})?", value):
        raise ValueError(f"{field}请填写实际秒数")
    time = float(value)
    if not math.isfinite(time):
        raise ValueError(f"{field}的秒数超出范围")
    return time


def aggregate(log_path, materials, data_root, run_kind):
    log_path, materials, data_root = Path(log_path), Path(materials), Path(data_root).resolve()
    runs = []
    people = {}
    answers = {form: read_answer(materials / f"{form}_答案.json") for form in "AB"}
    if any(key["set"] != name for name, key in answers.items()):
        raise ValueError("A、B 答案文件与记录的材料编号不一致")
    data_kinds = {item["dataKind"] for item in answers.values()}
    if len(data_kinds) != 1:
        raise ValueError("请分别汇总合成材料和脱敏业务材料")

    def submission(name, index):
        path = (data_root / name).resolve()
        if not name or data_root not in path.parents:
            raise ValueError(f"计时表第 {index} 行的结果文件必须位于指定目录内")
        return path

    for index, row in csv_read(log_path, TIMING_COLUMNS):
        identifier, order_no, tool, form = (row[field] for field in TIMING_COLUMNS[:4])
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,24}", identifier) or order_no not in {"1", "2"} or tool not in {"Excel", "DataPilot"} or form not in {"A", "B"}:
            raise ValueError(f"计时表第 {index} 行的代号、次序、工具或材料不合法")
        if any(row[field] not in {"是", "否"} for field in ("初版完成", "复验完成", "交接成功")) or not row["提示次数"].isascii() or not row["提示次数"].isdigit():
            raise ValueError(f"计时表第 {index} 行的完成、交接或提示次数格式有误")
        if any(existing["order"] == int(order_no) for existing in people.get(identifier, [])):
            raise ValueError(f"同一代号重复记录次序 {identifier}/{order_no}")
        if row["初版完成"] == "否" and row["复验完成"] == "是":
            raise ValueError(f"计时表第 {index} 行应先完成初版再进行复验")
        if row["结果文件"] and not (row["初版导出文件"] or row["复验导出文件"]):
            findings = unified_findings(submission(row["结果文件"], index))
        elif tool == "DataPilot" and not row["结果文件"] and row["初版导出文件"] and row["复验导出文件"]:
            findings = datapilot_findings(submission(row["初版导出文件"], index), submission(row["复验导出文件"], index))
        else:
            raise ValueError(f"计时表第 {index} 行请选择统一结果文件，或填写两份 DataPilot 原始导出文件")
        score = compute_score(answers[form], findings)
        initial_complete, retest_complete = row["初版完成"] == "是", row["复验完成"] == "是"
        retest_time = seconds(row["复验秒数"], "复验用时") if row["复验秒数"] else None
        if retest_complete and retest_time is None:
            raise ValueError(f"计时表第 {index} 行已完成复验，请补充实际复验秒数")
        run = {"id": identifier, "order": int(order_no), "tool": tool, "set": form,
               "initialSeconds": seconds(row["初版秒数"], "初版用时"), "retestSeconds": retest_time,
               "initialCompleted": initial_complete, "retestCompleted": retest_complete,
               "prompts": int(row["提示次数"]), "handoffSucceeded": row["交接成功"] == "是",
               "observations": row["卡住的位置"], "scores": score["stages"]}
        runs.append(run)
        people.setdefault(identifier, []).append(run)
    paired = []
    for identifier, measures in people.items():
        if len(measures) < 2:
            continue
        first, second = sorted(measures, key=lambda row: row["order"])
        if ((first["tool"], first["set"]), (second["tool"], second["set"])) not in ORDERS:
            raise ValueError(f"{identifier} 的两轮工具、材料和次序不符合轮换安排")
        if not all(run["initialCompleted"] and run["retestCompleted"] for run in measures):
            continue
        by_tool = {run["tool"]: run["initialSeconds"] + run["retestSeconds"] for run in measures}
        paired.append({"id": identifier, "excelSeconds": by_tool["Excel"], "dataPilotSeconds": by_tool["DataPilot"],
                       "excelMinusDataPilotSeconds": round(by_tool["Excel"] - by_tool["DataPilot"], 2)})

    tool_totals = {}
    for tool in ("Excel", "DataPilot"):
        records = [run for run in runs if run["tool"] == tool]
        totals = {"runs": len(records), "completedBothStages": sum(run["initialCompleted"] and run["retestCompleted"] for run in records),
                  "handoffs": sum(run["handoffSucceeded"] for run in records), "prompts": sum(run["prompts"] for run in records)}
        for phase in (PHASE_INITIAL, PHASE_RETEST):
            totals[phase] = {
                metric: sum(run["scores"][phase][metric] for run in records)
                for metric in ("hits", "falsePositivesIncludingWrongLabels", "missesIncludingWrongLabels", "evidencePass", "evidenceChecked")
            }
        tool_totals[tool] = totals
    return {
        "runKind": {"human": "人工试用记录", "dry-run": "流程自验，未计入人类试用"}[run_kind],
        "dataKind": data_kinds.pop(), "recordedParticipants": len(people) if run_kind == "human" else None,
        "recordedRuns": len(runs), "completedTimingPairs": len(paired),
        "medianPairedSecondsExcelMinusDataPilot": statistics.median(
            value["excelMinusDataPilotSeconds"] for value in paired) if paired and run_kind == "human" else None,
        "paired": paired, "toolTotals": tool_totals, "runs": runs,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="operation", required=True)
    create = commands.add_parser("generate")
    create.add_argument("directory", type=Path)
    score = commands.add_parser("score")
    score.add_argument("answer", type=Path)
    score.add_argument("--findings", type=Path)
    score.add_argument("--datapilot", type=Path, nargs=2, metavar=("INITIAL", "RETEST"))
    score.add_argument("--output", type=Path)
    summary = commands.add_parser("aggregate")
    summary.add_argument("timings", type=Path)
    summary.add_argument("--answers", type=Path, required=True)
    summary.add_argument("--submissions", type=Path, required=True)
    summary.add_argument("--run-kind", choices=["human", "dry-run"], required=True)
    summary.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.operation == "generate":
        generate(args.directory)
        print(args.directory)
    elif args.operation == "score":
        if bool(args.findings) == bool(args.datapilot):
            parser.error("请使用 --findings 或 --datapilot 选择一种结果输入方式")
        findings = unified_findings(args.findings) if args.findings else datapilot_findings(*args.datapilot)
        result = compute_score(read_answer(args.answer), findings)
        if args.output:
            dump(args.output, result)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        result = aggregate(args.timings, args.answers, args.submissions, args.run_kind)
        if args.output:
            dump(args.output, result)
        print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError) as error:
        raise SystemExit(str(error))
