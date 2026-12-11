/** The Workflows page: the reusable files a change's workflow is made from, by scope, in the shared
 * `FileListPage` frame — its Templates tab and its Steps tab. A workflow step is Markdown with frontmatter
 * and edits as text; a workflow template is a graph, so it edits on the same canvas as a change's
 * workflow — with its YAML a click away. Neither tab touches a change's own workflow: that is a
 * copy, and changes on its Workflow tab. */
import { type JSX } from "react";

import { workflowStepFields } from "@corvi/change-workflow/fields";
import { serializeWorkflowDefinition } from "@corvi/change-workflow/model";
import { apiClient } from "../app-root/api.ts";
import { FileEditor, type EditorFile } from "../app-root/ui/FileEditor.tsx";
import { FileListPage } from "../app-root/ui/FileListPage.tsx";
import { FieldDocs } from "../app-root/ui/FieldDocs.tsx";
import type { LeaveGuard, WorkflowsTab } from "../app-root/navigation.ts";
import { TemplateEditor, type EditorProps } from "./TemplateEditor.tsx";

function StepDocs({ highlight }: { highlight?: string; file: EditorFile; draft: string }): JSX.Element {
  return (
    <FieldDocs
      docs={workflowStepFields}
      title="The workflow step file"
      ariaLabel="workflow step file documentation"
      highlight={highlight}
    />
  );
}

function StepEditor(props: EditorProps): JSX.Element {
  return (
    <FileEditor
      {...props}
      documentName="workflow-step"
      placeholder="YAML frontmatter (label, kind, halt, phase, outcomes), then the step's instructions."
      docsKey="corvi:workflow-steps-docs"
      Docs={StepDocs}
      fields={workflowStepFields}
    />
  );
}

/** A new template: one agent step, which is also its start. */
const templateFor = (id: string): string =>
  serializeWorkflowDefinition({
    label: id,
    instructions: "",
    start: "plan",
    steps: [
      { id: "plan", label: "Plan", kind: "agent", halt: false, instructions: "", position: { x: 0, y: 0 } },
    ],
    edges: [],
  });

type TabProps = { tabs: JSX.Element; onGuard: (guard: LeaveGuard | null) => void };

function WorkflowTemplatesTab({ tabs, onGuard }: TabProps): JSX.Element {
  return (
    <FileListPage
      onGuard={onGuard}
      tabs={tabs}
      builtins
      api={apiClient.workflow.templates}
      view={{ name: "workflows", tab: "templates" }}
      pageClass="workflow-templates-page"
      title="Workflow templates"
      hint="A workflow template is a graph of workflow steps, and of other templates as blocks, that a change can start from: attaching one copies it into the change, where it can be changed without touching the template. Each template is one YAML file."
      empty="no workflow templates yet"
      repositoryHint={
        <>
          The templates a change's checkouts carry (
          <code>&lt;checkout&gt;/.corvi/workflow-templates/&lt;id&gt;.yaml</code>) — offered to changes of
          that repository before the others.
        </>
      }
      subjectNoun="workflow template"
      what="workflow template"
      templateFor={templateFor}
      Editor={TemplateEditor}
      extension=".yaml"
      toggles={false}
    />
  );
}

function WorkflowStepsTab({ tabs, onGuard }: TabProps): JSX.Element {
  return (
    <FileListPage
      onGuard={onGuard}
      tabs={tabs}
      builtins
      api={apiClient.workflow.steps}
      view={{ name: "workflows", tab: "steps" }}
      pageClass="workflow-steps-page"
      title="Workflow steps"
      hint="A workflow step is a reusable step — its name, who finishes it, whether to halt before it, and its instructions — that a workflow's toolbox offers. Each step is one Markdown file with YAML frontmatter."
      empty="no workflow steps yet"
      repositoryHint={
        <>
          The steps a change's checkouts carry (
          <code>&lt;checkout&gt;/.corvi/workflow-steps/&lt;id&gt;.md</code>).
        </>
      }
      subjectNoun="workflow step"
      what="workflow step"
      templateFor={(id) =>
        `---\nlabel: ${id}\nkind: agent\n---\nWhat to do in this step, and when it is done.\n`
      }
      Editor={StepEditor}
    />
  );
}

const TAB_TITLES: Readonly<Record<WorkflowsTab, string>> = { templates: "Templates", steps: "Steps" };

/** The sidebar's Workflows entry: the templates and the steps, a tab each. A tab is part of the
 * view, so changing it is a navigation: the URL says which, and unsaved edits are asked about
 * first, as on leaving the page. */
export function WorkflowsPage({
  tab,
  onTab,
  onGuard,
}: {
  tab: WorkflowsTab;
  onTab: (tab: WorkflowsTab) => void;
  onGuard: (guard: LeaveGuard | null) => void;
}): JSX.Element {
  const tabs = (
    <nav className="tabs workflows-tabs" aria-label="Workflows">
      {(["templates", "steps"] as const).map((one) => (
        <button
          key={one}
          type="button"
          className={tab === one ? "tab current" : "tab"}
          aria-current={tab === one ? "page" : undefined}
          onClick={() => onTab(one)}
        >
          {TAB_TITLES[one]}
        </button>
      ))}
    </nav>
  );
  return tab === "templates" ? (
    <WorkflowTemplatesTab key="templates" tabs={tabs} onGuard={onGuard} />
  ) : (
    <WorkflowStepsTab key="steps" tabs={tabs} onGuard={onGuard} />
  );
}
