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
  dataset: Dataset;
  profile: Profile;
  filters: FilterClause[];
  tools: WorkspaceTools;
  onChange: (tools: Partial<WorkspaceTools>) => void;
  onRememberAliases: (additions: FieldAlias[]) => void;
  onInspect: (source: Dataset, title: string) => void;
  onExport: (name: string, text: string) => void;
  onOpenDiagnostic: (plan: WorkflowPlan) => void;
}) {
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
