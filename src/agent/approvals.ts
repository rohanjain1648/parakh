import { randomUUID } from "node:crypto";

export interface ApprovalDecision {
  approved: boolean;
  reason: string;
  reviewerId: string;
}

export interface PendingApproval {
  id: string;
  runId: string;
  candidateId: string;
  action: string;
  outcome: string;
  subject: string;
  body: string;
  createdAt: string;
  expiresAt: string;
}

/**
 * Human-in-the-loop queue behind Omega's approveTool. The agent's call waits
 * here until a recruiter clicks Approve or Deny. Unanswered requests are denied
 * when they expire: the gate fails closed.
 */
export class ApprovalQueue {
  private pending = new Map<string, { item: PendingApproval; resolve: (d: ApprovalDecision) => void; timer: NodeJS.Timeout }>();
  constructor(
    private timeoutMs = 15 * 60_000,
    private onChange: () => void = () => {}
  ) {}

  request(item: Omit<PendingApproval, "id" | "createdAt" | "expiresAt">): Promise<ApprovalDecision> {
    const id = randomUUID();
    const now = Date.now();
    const full: PendingApproval = { ...item, id, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + this.timeoutMs).toISOString() };
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => this.resolve(id, false, `No recruiter response within ${Math.round(this.timeoutMs / 1000)}s, so it was not sent (fail closed).`, "timeout"),
        this.timeoutMs
      );
      this.pending.set(id, { item: full, resolve, timer });
      this.onChange();
    });
  }

  list(runId?: string): PendingApproval[] {
    return [...this.pending.values()].map((p) => p.item).filter((i) => !runId || i.runId === runId);
  }

  resolve(id: string, approved: boolean, reason: string, reviewerId: string): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.resolve({ approved, reason: reason || (approved ? "Approved by recruiter." : "Denied by recruiter."), reviewerId });
    this.onChange();
    return true;
  }

  denyAll(reason: string): void {
    for (const id of [...this.pending.keys()]) this.resolve(id, false, reason, "system");
  }
}
