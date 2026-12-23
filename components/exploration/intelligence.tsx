import type { PeriodSource } from "@/lib/diagnostics";
import { useMemo, useState } from "react";
import { makeDemo, profileDataset } from "@/lib/data-engine";
import { starterKnowledge } from "@/lib/knowledge";
import type { WorkflowState } from "@/lib/workbench";
import { RotateCcw } from "lucide-react";
import {
  type Dataset,
  type Profile,
  type FilterClause,
} from "@/lib/data-engine";
import { type WorkspaceTools } from "@/lib/workspace-tools";
import { type WorkflowPlan } from "@/lib/workbench";
import { type FieldAlias } from "@/lib/workspace-kit";
import { WorkflowPanel } from "./workflow-panel";
import { KnowledgePanel } from "./knowledge-panel";
export function IntelligenceWorkspace({
  tour,
  dataset,
  profile,
  filters,
  tools,
  onChange,
  onRememberAliases,
  onInspect,
  onExport,
  onOpenDiagnostic,
}: {
  tour?: "analysis" | "policy" | null;
  dataset: Dataset;
  profile: Profile;
  filters: FilterClause[];
  tools: WorkspaceTools;
  onChange: (tools: Partial<WorkspaceTools>) => void;
  onRememberAliases: (additions: FieldAlias[]) => void;
  onInspect: (source: PeriodSource, title: string, description: string) => void;
  onExport: (name: string, text: string) => void;
  onOpenDiagnostic: (plan: WorkflowPlan) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  if (tour) return <div className="diagnostic-stack">
    <section className="dp-tour-bar">
      <div><strong>{tour === "analysis" ? "零售样例 · 分析销售额变化" : "校园样例 · 查找到账期限"}</strong>
        <p>{tour === "analysis" ? "生成计划，确认后执行。展开执行记录，再从变化摘要回查数据。" : "按语义查找原文，比较两版工作日要求。点击条款可核对出处。"}</p>
      </div>
      <button className="button subtle" onClick={() => setAttempt(n => n + 1)}><RotateCcw size={16}/>重新体验</button>
      <a href="#/overview" className="text-button">返回首页</a>
    </section>
    <Practice key={attempt} tour={tour} onInspect={onInspect} onExport={onExport} />
  </div>;
  return (
    <div className="diagnostic-stack">
      <WorkflowPanel
        dataset={dataset}
        profile={profile}
        filters={filters}
        state={tools.workflow}
        onChange={(workflow) => onChange({ workflow })}
        onRememberAliases={onRememberAliases}
        documents={tools.documents}
        metrics={tools.metrics}
        onInspect={onInspect}
        onExport={onExport}
        onOpenDiagnostic={onOpenDiagnostic}
      />
      <KnowledgePanel
        documents={tools.documents}
        onChange={(documents) => onChange({ documents })}
        onExport={onExport}
      />
    </div>
  );
}

// Keep practice inputs, plans and source documents out of the persisted workspace.
function Practice({tour, onInspect, onExport}: {
  tour: "analysis" | "policy";
  onInspect: (source: PeriodSource, title: string, description: string) => void;
  onExport: (name: string, text: string) => void;
}) {
  const [sample] = useState(makeDemo);
  const profile = useMemo(() => profileDataset(sample), [sample]);
  const [documents, setDocuments] = useState(() => starterKnowledge.filter(doc => doc.id.startsWith("demo-reimbursement")));
  const [workflow, setWorkflow] = useState<WorkflowState>({ question: "按地区和渠道拆解销售额变化", plan: null });
  if (tour === "policy") return <KnowledgePanel practice documents={documents} onChange={setDocuments} onExport={onExport}/>;
  return <WorkflowPanel practice dataset={sample} profile={profile} filters={[]} state={workflow}
    onChange={setWorkflow} documents={[]} metrics={[]} onInspect={onInspect} onExport={onExport}/>;
}
