const $ = (s) => document.querySelector(s);
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const OUTCOME = { advance: "Advance", needs_clarification: "Needs clarification", reject: "Reject" };
const MARK = { met: "✓", not_met: "✗", unclear: "?", excluded: "–" };
const STATUS_WORD = { met: "Met", not_met: "Not met", unclear: "Unclear", excluded: "Not assessed" };
const FLAG = {
  injection_attempt: "The CV contains text that tries to instruct the screener. It was ignored. Read this CV yourself.",
  ungrounded_evidence: "The model quoted text that is not in the CV. Those verdicts were downgraded to unclear instead of trusted.",
  met_without_evidence: "The model said a requirement was met but gave no quote, so it was downgraded to unclear.",
  verifier_disagreed: "A second, independent check disagreed with a rejection, so Parakh asks the candidate instead of rejecting.",
  verifier_failed: "The second check failed to run, so no rejection was made.",
  model_output_invalid: "The model's answer could not be read. Every verdict is unclear; re-run or review by hand.",
  model_output_missing: "The model skipped some requirements; those are marked unclear.",
  model_status_invalid: "The model gave an unknown status for some requirements; those are marked unclear."
};
const REMOVED = {
  name: "name", email: "email", phone: "phone", link: "profile links", date_of_birth: "date of birth", age: "age",
  personal_field: "personal fields (gender, marital status, address and similar)", institution: "college or school names",
  pincode: "PIN code", photo: "photo", gender_or_marital_marker: "gender or marital words"
};

const state = { cvs: [], runId: null, run: null, selected: null, sig: {} };

/* ---------- setup ---------- */
function renderCvList() {
  $("#cvlist").innerHTML = state.cvs
    .map((c, i) => `<li><span>${esc(c.label)}</span><button type="button" data-rm="${i}" aria-label="Remove ${esc(c.label)}">Remove</button></li>`)
    .join("");
}
$("#cvlist").addEventListener("click", (e) => {
  const i = e.target.dataset.rm;
  if (i !== undefined) { state.cvs.splice(Number(i), 1); renderCvList(); }
});
async function addFiles(files) {
  for (const f of files) state.cvs.push({ label: f.name, text: await f.text() });
  renderCvList();
}
$("#files").addEventListener("change", (e) => addFiles(e.target.files));
const drop = $("#drop");
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); addFiles(e.dataTransfer.files); });
$("#addPaste").addEventListener("click", () => {
  const t = $("#pasteText").value.trim();
  if (!t) return;
  state.cvs.push({ label: `Pasted CV ${state.cvs.length + 1}`, text: t });
  $("#pasteText").value = "";
  renderCvList();
});
$("#loadSamples").addEventListener("click", async () => {
  const s = await (await fetch("/api/samples")).json();
  $("#jd").value = s.jd;
  state.cvs = s.candidates;
  renderCvList();
});
$("#start").addEventListener("click", async () => {
  $("#setupError").textContent = "";
  const btn = $("#start");
  btn.disabled = true;
  try {
    const r = await fetch("/api/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jd: $("#jd").value, candidates: state.cvs }) });
    const body = await r.json();
    if (!r.ok) throw new Error(body.error);
    state.runId = body.id;
    state.selected = null;
    state.sig = {};
    $("#empty").hidden = true;
    $("#run").hidden = false;
    poll();
  } catch (err) {
    $("#setupError").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

/* ---------- run view ---------- */
const sigChanged = (key, value) => {
  const s = JSON.stringify(value);
  if (state.sig[key] === s) return false;
  state.sig[key] = s;
  return true;
};
const time = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }) : "");

function renderStatus(run) {
  const live = !["done", "error"].includes(run.status);
  const label = { analysing: "Reading the job description", screening: "Screening candidates", awaiting_approval: "Waiting for your approval", done: "Done", error: "Stopped" }[run.status];
  $("#status").innerHTML = `<span class="dot ${live ? "live" : ""}" aria-hidden="true"></span><span>${esc(label)}</span>${
    run.summary ? `<span class="summary">${esc(run.summary)}</span>` : ""
  }${run.error ? `<span class="error">${esc(run.error)}</span>` : ""}`;
}

function renderApprovals(run) {
  $("#approvals").hidden = run.pending.length === 0;
  if (!sigChanged("approvals", run.pending.map((p) => p.id))) return;
  $("#approvalList").innerHTML = run.pending
    .map(
      (p) => `<div class="approval" data-id="${esc(p.id)}">
        <div><h3>Email to ${esc(p.candidateId)}: ${esc(p.subject)}</h3>
        <p class="meta">Outcome ${esc(OUTCOME[p.outcome] ?? p.outcome)}. Expires ${esc(time(p.expiresAt))} if you do nothing, and then it is not sent.</p></div>
        <pre>${esc(p.body)}</pre>
        <div class="actions">
          <input type="text" placeholder="Note for the audit log (optional)" aria-label="Note for ${esc(p.candidateId)}" />
          <button type="button" class="approve" data-act="approve">Approve and send</button>
          <button type="button" class="deny" data-act="deny">Don't send</button>
        </div></div>`
    )
    .join("");
}
$("#approvalList").addEventListener("click", async (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  const card = e.target.closest(".approval");
  card.querySelectorAll("button").forEach((b) => (b.disabled = true));
  await fetch(`/api/approvals/${card.dataset.id}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ approved: act === "approve", reason: card.querySelector("input").value })
  });
  poll();
});

function renderJob(run) {
  if (!run.job || !sigChanged("job", run.job)) return;
  const reqs = run.job.requirements;
  const active = reqs.filter((r) => !r.excluded);
  const excluded = reqs.filter((r) => r.excluded);
  $("#job").innerHTML = `
    <div class="job-head"><h2>What this job asks for</h2><span class="hint">${active.length} requirements assessed, read from your job description with a quote for each</span></div>
    <ul class="reqs">${active.map((r) => `<li>${esc(r.text)}<span class="imp">${r.importance === "required" ? "must have" : "nice to have"}</span></li>`).join("")}</ul>
    ${excluded.length || run.job.dropped.length ? `<div class="fairness">
      ${excluded
        .map((r) => `<p><strong>Not assessed</strong> <span class="excluded">${esc(r.text)}</span><br/>${esc(r.excluded.reason)}</p>`)
        .join("")}
      ${run.job.dropped.map((d) => `<p><strong>Dropped</strong> "${esc(d.text)}" was suggested by the model but is not in your job description.</p>`).join("")}
    </div>` : ""}`;
}

function renderCandidates(run) {
  const items = run.candidates.map((c) => {
    const r = run.results[c.id];
    const ov = run.overrides[c.id];
    return { ...c, outcome: ov?.outcome ?? r?.decision.outcome ?? "pending", score: r?.decision.score, overridden: Boolean(ov) };
  });
  if (!state.selected || !run.results[state.selected]) state.selected = items.find((i) => run.results[i.id])?.id ?? state.selected;
  if (!sigChanged("cands", [items, state.selected])) return;
  $("#candidates").innerHTML = items
    .map(
      (i) => `<button type="button" class="cand" data-cid="${esc(i.id)}" aria-current="${i.id === state.selected}">
        <span class="cid">${esc(i.id)}</span>
        <span class="outcome o-${esc(i.outcome)}">${esc(i.outcome === "pending" ? "Screening" : OUTCOME[i.outcome])}${i.overridden ? " (you)" : ""}</span>
        <span class="score">${i.score ?? ""}</span>
        <span class="file" title="File name, shown to you only. The agent sees ${esc(i.id)}.">${esc(i.label)}</span>
      </button>`
    )
    .join("");
}
$("#candidates").addEventListener("click", (e) => {
  const b = e.target.closest(".cand");
  if (!b) return;
  state.selected = b.dataset.cid;
  state.sig.cands = null;
  state.sig.detail = null;
  render();
});

function renderDetail(run) {
  const cid = state.selected;
  const r = run.results[cid];
  const payload = [cid, r, run.overrides[cid], run.delivery[cid], run.notes[cid]];
  if (!sigChanged("detail", payload)) return;
  const el = $("#detail");
  if (!r) {
    el.innerHTML = `<p class="hint">${run.status === "error" ? "Screening stopped before this candidate." : "Results appear here as each candidate is screened."}</p>`;
    return;
  }
  const reqs = run.job.requirements;
  const verdict = new Map(r.verdicts.map((v) => [v.requirementId, v]));
  const d = r.decision;
  const why =
    d.outcome === "advance"
      ? "Every must-have requirement is met, with a quoted line from the CV for each."
      : d.outcome === "reject"
        ? `A must-have requirement is not met, and a second independent check agreed: ${d.reasonCodes.map((c) => esc(reqs.find((x) => x.id === c.split(":")[1])?.text)).join("; ")}.`
        : "The CV does not settle every must-have. Parakh asks rather than rejects on missing information.";
  const ov = run.overrides[cid];
  const del = run.delivery[cid];
  const rows = reqs
    .map((q) => {
      if (q.excluded)
        return `<tr class="row-excluded"><td class="mark"><span class="m m-excluded" aria-label="Not assessed">${MARK.excluded}</span></td>
          <td class="req">${esc(q.text)}<small>${q.importance === "required" ? "must have" : "nice to have"}</small></td>
          <td><span class="quote">${esc(q.jdQuote)}</span></td>
          <td class="cvq"><span class="noquote">Not assessed: screens on ${esc(q.excluded.category.replaceAll("_", " "))}.</span></td></tr>`;
      const v = verdict.get(q.id);
      const st = v?.status ?? "unclear";
      return `<tr class="row-${st}"><td class="mark"><span class="m m-${st}" title="${STATUS_WORD[st]}" aria-label="${STATUS_WORD[st]}">${MARK[st]}</span></td>
        <td class="req">${esc(q.text)}<small>${q.importance === "required" ? "must have" : "nice to have"}</small></td>
        <td><span class="quote">${esc(q.jdQuote)}</span></td>
        <td class="cvq">${v?.cvQuote ? `<span class="quote">${esc(v.cvQuote)}</span>` : `<span class="noquote">No line in the CV</span>`}
          <span class="reason">${esc(v?.reasoning)}</span>
          ${(v?.flags ?? []).filter((f) => f !== "rejection_confirmed_by_second_pass").map((f) => `<span class="tag">${esc(f.replaceAll("_", " "))}</span> `).join("")}
          ${(v?.flags ?? []).includes("rejection_confirmed_by_second_pass") ? `<span class="reason">Confirmed by a second independent check.</span>` : ""}
        </td></tr>`;
    })
    .join("");

  el.innerHTML = `
    <div class="verdict-head">
      <div><h2>${esc(cid)} <span class="outcome o-${esc(d.outcome)}">${esc(OUTCOME[d.outcome])}</span></h2>
      <p class="why">${why}</p></div>
      <div class="bigscore"><b>${d.score}</b><span>out of 100, computed from<br/>the verified verdicts below</span></div>
    </div>
    ${ov ? `<p class="overridden">You changed this to <b>${esc(OUTCOME[ov.outcome])}</b>: ${esc(ov.note)}</p>` : ""}
    ${d.questions.length ? `<div><h3>Questions to ask the candidate</h3><ol class="questions">${d.questions.map((q) => `<li>${esc(q)}</li>`).join("")}</ol></div>` : ""}
    ${r.flags.length ? `<div class="flags">${r.flags.map((f) => `<p class="flag"><b>${esc(f.replaceAll("_", " "))}.</b> ${esc(FLAG[f] ?? "")}</p>`).join("")}</div>` : ""}
    <p class="blind"><b>What the agent never saw:</b> ${
      r.redaction.removed.length ? r.redaction.removed.map((x) => `${esc(REMOVED[x.category] ?? x.category)} (${x.count})`).join(", ") : "nothing needed removing"
    }.</p>
    <table class="ledger">
      <thead><tr><th></th><th>Requirement</th><th>The job description says</th><th>The CV says</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${del ? `<p class="delivery">Email: ${del.status === "sent" ? "sent" : "not sent"} (${esc(del.by)}${del.reason ? `: ${esc(del.reason)}` : ""}).</p>` : ""}
    <details class="anon"><summary>Show the anonymised CV the agent read</summary><pre>${esc(r.redaction.redactedText)}</pre></details>
    <details class="override"><summary>Disagree? Override this call</summary>
      <form id="ovForm">
        <select name="outcome" aria-label="New outcome">
          <option value="advance">Advance</option><option value="needs_clarification">Needs clarification</option><option value="reject">Reject</option>
        </select>
        <input name="note" required placeholder="Why? This goes in the audit log" aria-label="Reason for override" />
        <button type="submit" class="secondary">Save override</button>
      </form>
    </details>`;
  $("#ovForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const res = await fetch(`/api/runs/${state.runId}/overrides`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ candidateId: cid, outcome: f.get("outcome"), note: f.get("note") })
    });
    if (!res.ok) alertInline((await res.json()).error);
    poll();
  });
}
function alertInline(msg) {
  const p = document.createElement("p");
  p.className = "error";
  p.textContent = msg;
  $("#ovForm").after(p);
}

function renderFeeds(run) {
  if (sigChanged("feed", run.events.length))
    $("#feed").innerHTML = run.events.map((e) => `<li class="k-${esc(e.kind)}"><time>${esc(time(e.at))}</time><span>${esc(e.text)}</span></li>`).join("");
  if (sigChanged("audit", run.audit.length))
    $("#audit").innerHTML = run.audit
      .map((a) => `<li><time>${esc(time(a.at))}</time><span>${esc(a.actor)} ${esc(a.kind)}${a.candidateId ? ` ${esc(a.candidateId)}` : ""}: ${esc(a.detail)}</span></li>`)
      .join("");
}

function render() {
  const run = state.run;
  if (!run) return;
  renderStatus(run);
  renderApprovals(run);
  renderJob(run);
  renderCandidates(run);
  renderDetail(run);
  renderFeeds(run);
}

let timer = null;
async function poll() {
  clearTimeout(timer);
  if (!state.runId) return;
  try {
    const r = await fetch(`/api/runs/${state.runId}`);
    if (r.ok) {
      state.run = await r.json();
      render();
    }
  } finally {
    if (!state.run || !["done", "error"].includes(state.run.status)) timer = setTimeout(poll, 900);
  }
}

(async () => {
  const c = await (await fetch("/api/config")).json();
  $("#config").innerHTML = `<div><dt>Screening model</dt><dd>${esc(c.provider)}</dd></div>
    <div><dt>Agent</dt><dd>${esc(c.agentModel)}</dd></div>
    <div><dt>Future AGI tracing</dt><dd class="${c.tracing ? "" : "off"}">${c.tracing ? "On" : "Off"}</dd></div>`;
})();
