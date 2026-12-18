import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";

export interface AuditEntry {
  at: string;
  runId: string;
  candidateId?: string;
  /** sha256 of the anonymised CV: lets the agent recognise the same CV in a later run. */
  fingerprint?: string;
  kind: "approval" | "override" | "note" | "sent" | "run";
  actor: string;
  detail: string;
}

export interface OutboxItem {
  at: string;
  runId: string;
  candidateId: string;
  subject: string;
  body: string;
  approvedBy: string;
}

interface StoreData {
  audit: AuditEntry[];
  outbox: OutboxItem[];
}

/**
 * Durable memory for the agent and the audit trail for the recruiter: every
 * approval, override, note and sent message, with who did it and when.
 * Path null = in memory only (tests).
 */
export class Store {
  private data: StoreData = { audit: [], outbox: [] };
  constructor(private path: string | null = "data/store.json") {
    if (path && existsSync(path)) {
      try {
        this.data = { ...this.data, ...JSON.parse(readFileSync(path, "utf8")) };
      } catch {
        // corrupt file: start fresh rather than crash the server
      }
    }
  }

  private save(): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.data, null, 2));
  }

  audit(entry: Omit<AuditEntry, "at">): void {
    this.data.audit.push({ at: new Date().toISOString(), ...entry });
    this.save();
  }

  send(item: Omit<OutboxItem, "at">): void {
    this.data.outbox.push({ at: new Date().toISOString(), ...item });
    this.audit({ runId: item.runId, candidateId: item.candidateId, kind: "sent", actor: item.approvedBy, detail: item.subject });
  }

  outbox(runId?: string): OutboxItem[] {
    return this.data.outbox.filter((o) => !runId || o.runId === runId);
  }

  auditLog(runId?: string): AuditEntry[] {
    return this.data.audit.filter((a) => !runId || a.runId === runId);
  }

  /** Recruiter overrides on this same CV in earlier runs: memory the agent reports back. */
  overridesFor(fingerprint: string): AuditEntry[] {
    return this.data.audit.filter((a) => a.kind === "override" && a.fingerprint === fingerprint);
  }
}

export function cvFingerprint(redactedText: string): string {
  return createHash("sha256").update(redactedText.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 16);
}
