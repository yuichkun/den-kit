import type { EdgeId, NodeId, PortId } from './schema.ts';

export type Severity = 'error' | 'warning' | 'info';

/** A validation or compile finding, attached to the node/port/edge it concerns. */
export interface Issue {
  severity: Severity;
  /** Stable machine id, e.g. `cycle`, `voice-to-global`, `unknown-type`. */
  code: string;
  message: string;
  node?: NodeId;
  port?: PortId;
  edge?: EdgeId;
  /** Codebox-relative position, when the issue is inside codebox source. */
  line?: number;
  column?: number;
  /** Inside a part: the original ids from the main patch down (the part's uses, then the node inside). `node` is the first. */
  path?: NodeId[];
}

export const hasErrors = (issues: readonly Issue[]) => issues.some(i => i.severity === 'error');

/** One line for the AI; inside a part, the node is named by its path (`use › inner`). */
export function formatIssue(issue: Issue): string {
  const node = issue.path && issue.path.length > 1 ? issue.path.join(' › ') : issue.node;
  const where = [node, issue.port].filter(Boolean).join('.');
  const at = issue.line ? `:${issue.line}${issue.column ? `:${issue.column}` : ''}` : '';
  return `${issue.severity} ${issue.code}${where ? ` @${where}${at}` : ''}: ${issue.message}`;
}
