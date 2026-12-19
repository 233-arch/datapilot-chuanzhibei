"use client";

import { useRef, useState } from "react";
import { Download, LoaderCircle } from "lucide-react";
import type { Dataset, FieldType } from "@/lib/data-engine";

export function ExcelExportButton({ dataset, types, disabled, className = "button subtle" }: {
  dataset: () => Dataset;
  types?: Record<string, FieldType>;
  disabled?: boolean;
  className?: string;
}) {
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  async function download() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setMessage("");
    setFailed(false);
    try {
      const data = dataset();
      const { datasetExcelRows, workbookBlob } = await import("@/lib/excel-export");
      const blob = await workbookBlob([{ sheet: "数据", data: datasetExcelRows(data, types) }]);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = data.name.replace(/\.[^.]+$/, "") + ".xlsx";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage("Excel 文件已生成。");
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : "Excel 导出失败，请重试。");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  return <span className="excel-export-control">
    <button type="button" className={className} disabled={disabled || busy} onClick={() => void download()}>
      {busy ? <LoaderCircle size={16} className="spin" /> : <Download size={16} />}
      {busy ? "正在导出…" : "导出 Excel"}
    </button>
    {message && <span className="excel-export-feedback" role={failed ? "alert" : "status"}>{message}</span>}
  </span>;
}
