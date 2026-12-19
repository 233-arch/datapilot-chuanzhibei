"""Reproduce service economics from recorded synthetic evaluation evidence."""

import hashlib
import json
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "docs" / "evidence"
MODEL_REPORT = EVIDENCE / "2026-12-19-workflow-model.json"
CAMPUS_REPORT = EVIDENCE / "2026-12-19-commercial-campus.json"


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def api_cost(input_tokens, output_tokens, input_price, output_price):
    return (Decimal(input_tokens) * input_price + Decimal(output_tokens) * output_price) / Decimal(1_000_000)


def money(value, places="0.000001"):
    return str(Decimal(value).quantize(Decimal(places)))


model = read(MODEL_REPORT)
campus = read(CAMPUS_REPORT)
assert model["model"] == "deepseek-flash"
calls = [case for case in model["cases"] if case.get("mode") == "model" and case["providerRequests"] == 1]
assert len(calls) == 5 and all(call["passed"] for call in calls)
assert not campus["humanObservations"]

# Public RMB rates for uncached input and output, accessed 2026-12-19.
peak_in, peak_out = Decimal(2), Decimal(8)
off_in, off_out = Decimal(1), Decimal(4)
total_input = sum(case["usage"]["input"] for case in calls)
total_output = sum(case["usage"]["output"] for case in calls)
peak_total = api_cost(total_input, total_output, peak_in, peak_out)
off_total = api_cost(total_input, total_output, off_in, off_out)

stages = [stage for case in campus["cases"] for stage in case["stages"].values()]
assert len(stages) == 4
assert sum(stage["hits"] for stage in stages) == 30
assert sum(stage["evidencePass"] for stage in stages) == 30
assert all(case["identicalExportAfterHandoff"] for case in campus["cases"])
assert all(case["importedSharedRuleTemplate"] for case in campus["cases"])

plans = [
    {"name": "社团试点服务", "price": 399, "supportHours": 3, "infraAllocation": 30, "reserve": 30},
    {"name": "机构年度服务", "price": 1499, "supportHours": 11, "infraAllocation": 120, "reserve": 100},
]
hourly_cost = 60
valuation_per_hour = 30
fixed_budget = 1200
for plan in plans:
    plan["directCost"] = plan["supportHours"] * hourly_cost + plan["infraAllocation"] + plan["reserve"]
    plan["contribution"] = plan["price"] - plan["directCost"]
    plan["contributionRatePct"] = money(Decimal(plan["contribution"]) / plan["price"] * 100, "0.01")
    plan["breakEvenUnits"] = (fixed_budget + plan["contribution"] - 1) // plan["contribution"]
    plan["purchaserBreakEvenHours"] = money(Decimal(plan["price"]) / valuation_per_hour, "0.01")

report = {
    "asOf": "2026-12-19",
    "scope": "公开价格、既有真实API用量及合成台账工程证据。服务价格、工时和购买方时间价值为假设，未取得付费记录。",
    "evidence": {
        "model": {"path": str(MODEL_REPORT.relative_to(ROOT).as_posix()), "sha256": sha256(MODEL_REPORT)},
        "campus": {"path": str(CAMPUS_REPORT.relative_to(ROOT).as_posix()), "sha256": sha256(CAMPUS_REPORT)},
    },
    "api": {
        "model": model["model"],
        "pricingSource": "https://api-docs.deepseek.com/zh-cn/quick_start/pricing/",
        "pricingDate": "2026-12-19",
        "peakRmbPerMillion": {"uncachedInput": 2, "output": 8},
        "offPeakRmbPerMillion": {"uncachedInput": 1, "output": 4},
        "observedCalls": [{"case": call["label"], "input": call["usage"]["input"], "output": call["usage"]["output"]} for call in calls],
        "totalInput": total_input,
        "totalOutput": total_output,
        "estimatedPeakTotalRmb": money(peak_total),
        "estimatedOffPeakTotalRmb": money(off_total),
        "estimatedPeakMeanPerCallRmb": money(peak_total / len(calls), "0.0000001"),
        "equalMixPeakPer1000Rmb": money(peak_total / len(calls) * 1000, "0.0001"),
        "stressCase": {"inputPerCall": 4000, "outputPerCall": 500, "calls": 1000,
                       "peakRmb": money(api_cost(4000 * 1000, 500 * 1000, peak_in, peak_out), "0.01")},
    },
    "functionalEvidence": {
        "syntheticSets": len(campus["cases"]),
        "stageFindings": sum(stage["hits"] for stage in stages),
        "sourceChecks": sum(stage["evidencePass"] for stage in stages),
        "falsePositives": sum(stage["falsePositivesIncludingWrongLabels"] for stage in stages),
        "misses": sum(stage["missesIncludingWrongLabels"] for stage in stages),
        "handoffReplays": sum(case["identicalExportAfterHandoff"] for case in campus["cases"]),
        "sharedTemplateImports": sum(case["importedSharedRuleTemplate"] for case in campus["cases"]),
        "humanObservations": False,
    },
    "businessAssumptions": {
        "supportHourlyCostRmb": hourly_cost,
        "purchaserTimeValueRmbPerHour": valuation_per_hour,
        "oneTimeLaunchBudgetRmb": fixed_budget,
        "plans": plans,
        "pilotScenario": {"potentialVoluntaryTrialGroups": 4, "assumedPaidGroups": 2,
                          "revenue": 2 * plans[0]["price"], "directCost": 2 * plans[0]["directCost"],
                          "contribution": 2 * plans[0]["contribution"],
                          "afterLaunchBudget": 2 * plans[0]["contribution"] - fixed_budget},
        "paymentRecordsAvailable": False,
    },
}

output = ROOT / "outputs" / "commercial-value-evaluation.json"
output.parent.mkdir(exist_ok=True)
output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"Observed calls: {len(calls)}, input={total_input}, output={total_output}")
print(f"Estimated peak total: CNY {money(peak_total)}; per 1000 same mix: CNY {report['api']['equalMixPeakPer1000Rmb']}")
print(f"Synthetic findings and source checks: {report['functionalEvidence']['stageFindings']}/30")
for plan in plans:
    print(f"{plan['name']}: price={plan['price']}, direct cost={plan['directCost']}, contribution={plan['contribution']}, break-even units={plan['breakEvenUnits']}")
print(output)
