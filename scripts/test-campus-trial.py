"""Exercise organizer scoring and material isolation without recording a study."""
import hashlib
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import campus_reconcile_trial as trial


class CampusTrialTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory(prefix="datapilot-campus-trial-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        trial.generate(self.root)
        self.answers = self.root / "主持人材料"
        self.key = trial.read_answer(self.answers / "A_答案.json")

    def test_distributed_sources_match_answer_digests_and_hide_answer_files(self):
        with ZipFile(self.root / "校园对账_参与者材料.zip") as bundle:
            self.assertEqual(len(bundle.namelist()), 8)
            self.assertIsNone(bundle.testzip())
            for name in "AB":
                key = trial.read_answer(self.answers / f"{name}_答案.json")
                self.assertEqual([entry["rows"] for entry in key["files"].values()], [96, 97, 96])
                for filename, entry in key["files"].items():
                    body = bundle.read(f"参与者材料/{name}/{filename}")
                    self.assertTrue(body.startswith(b"\xef\xbb\xbf"))
                    self.assertEqual(hashlib.sha256(body).hexdigest(), entry["sha256"])
            self.assertFalse(any(name.endswith((".json", ".py")) for name in bundle.namelist()))
        second_key = trial.read_answer(self.answers / "B_答案.json")
        self.assertTrue({item["编号"] for item in self.key["findings"]}.isdisjoint(item["编号"] for item in second_key["findings"]))

    def test_missed_wrong_and_misattributed_results_affect_different_metrics(self):
        findings = [dict(item) for item in self.key["findings"]]
        findings[0]["结论"] = next(label for label in sorted(trial.INITIAL_LABELS) if label != findings[0]["结论"])
        findings[1][trial.EVIDENCE[0]] = [99999]
        missing = findings.pop(2)
        findings.append({**missing, "编号": "unexpected-id"})
        initial = trial.compute_score(self.key, findings)["stages"][trial.PHASE_INITIAL]
        self.assertEqual((initial["hits"], initial["falsePositivesIncludingWrongLabels"], initial["missesIncludingWrongLabels"]), (4, 2, 2))
        self.assertEqual((initial["evidencePass"], initial["evidenceChecked"]), (3, 4))
        self.assertEqual(initial["wrongSourceIds"], [findings[1]["编号"]])
        self.assertEqual(initial["missingIds"], [missing["编号"]])

    def test_empty_results_and_duplicate_submissions(self):
        stages = trial.compute_score(self.key, [])["stages"]
        self.assertEqual(stages[trial.PHASE_INITIAL]["recall"], 0)
        self.assertIsNone(stages[trial.PHASE_INITIAL]["precision"])
        self.assertEqual(stages[trial.PHASE_RETEST]["missesIncludingWrongLabels"], 9)
        duplicate = self.key["findings"][0]
        with self.assertRaisesRegex(ValueError, "重复记录"):
            trial.compute_score(self.key, [duplicate, duplicate])

    def test_aggregate_counts_completed_pairs_and_excludes_dry_run_from_human_metrics(self):
        log = self.root / "record.csv"
        empty = self.root / "empty.csv"
        trial.csv_write(empty, trial.FINDING_COLUMNS, [])
        example_rows = [
            ("P01", 1, "Excel", "A", 120, 100, "是", "是", 2, "是", empty.name, "", "", ""),
            ("P01", 2, "DataPilot", "B", 80, 70, "是", "是", 0, "否", empty.name, "", "", ""),
            ("P02", 1, "DataPilot", "A", 150, "", "否", "否", 1, "否", empty.name, "", "", ""),
            ("P02", 2, "Excel", "B", 100, 75, "是", "是", 0, "是", empty.name, "", "", ""),
        ]
        trial.csv_write(log, trial.TIMING_COLUMNS, example_rows)
        dry = trial.aggregate(log, self.answers, self.root, "dry-run")
        self.assertEqual((dry["recordedRuns"], dry["completedTimingPairs"]), (4, 1))
        self.assertIsNone(dry["recordedParticipants"])
        self.assertIsNone(dry["medianPairedSecondsExcelMinusDataPilot"])
        self.assertEqual(dry["toolTotals"]["Excel"]["handoffs"], 2)
        recorded = trial.aggregate(log, self.answers, self.root, "human")
        self.assertEqual(recorded["medianPairedSecondsExcelMinusDataPilot"], 70)
        self.assertEqual(recorded["recordedParticipants"], 2)
        invalid = list(example_rows[1])
        invalid[3] = "A"
        trial.csv_write(log, trial.TIMING_COLUMNS, [example_rows[0], invalid])
        with self.assertRaisesRegex(ValueError, "轮换安排"):
            trial.aggregate(log, self.answers, self.root, "dry-run")

    def test_rejects_submissions_outside_run_directory(self):
        log = self.root / "record.csv"
        trial.csv_write(log, trial.TIMING_COLUMNS, [
            ("P01", 1, "Excel", "A", 120, "", "否", "否", 0, "否", "../other.csv", "", "", ""),
        ])
        with self.assertRaisesRegex(ValueError, "指定目录内"):
            trial.aggregate(log, self.answers, self.root, "dry-run")


if __name__ == "__main__":
    unittest.main()
