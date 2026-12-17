"use client";

import { Check, CircleAlert, Eye, EyeOff, MessageSquarePlus, Play, Send, Sparkles, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/components/feedback/Toast";
import { Button, IconButton, Spinner } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Data";
import { Textarea } from "@/components/ui/Form";
import { Banner } from "@/components/ui/Notice";
import { ApiError, api } from "@/lib/api";
import type { AgentProposal, AgentSession, LayoutCommand, LayoutDoc, LayoutOut, LayoutReport } from "@/lib/api";

export type AgentPreview = { proposalId: string; option: number; label: string; doc: LayoutDoc; report: LayoutReport };

type Issue = { code: string; severity: string; message: string; ref?: string | null };
type OptionSummary = {
  blocked: boolean;
  new_issues: Issue[];
  resolved_issues: Issue[];
  changes: { added: string[]; removed: string[]; modified: string[]; zones_added: string[]; zones_removed: string[]; other: string[] };
};

const EXAMPLES = ["입구 오른쪽에 안내판을 세워줘", "빈 곳에 부스 2개 추가하고 시뮬레이션 돌려줘", "최근 실행 결과에서 대기가 긴 곳 알려줘"];

function message(caught: unknown, fallback: string): string {
  return caught instanceof ApiError ? caught.message : fallback;
}

function changeText(summary: OptionSummary): string {
  const c = summary.changes;
  const parts = [
    c.added.length && `추가 ${c.added.length}`,
    c.modified.length && `수정 ${c.modified.length}`,
    c.removed.length && `삭제 ${c.removed.length}`,
    c.zones_added.length && `구역 추가 ${c.zones_added.length}`,
    c.zones_removed.length && `구역 삭제 ${c.zones_removed.length}`,
    c.other.length && "운영 설정 변경",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "변경 없음";
}

function ProposalCard({
  proposal,
  revision,
  choice,
  onChoice,
  preview,
  onPreview,
  onApprove,
  onReject,
  acting,
}: {
  proposal: AgentProposal;
  revision: number;
  choice: number;
  onChoice: (index: number) => void;
  preview: AgentPreview | null;
  onPreview: (index: number | null) => void;
  onApprove: () => void;
  onReject: () => void;
  acting: boolean;
}) {
  const stale = proposal.base_revision !== revision;
  const options = proposal.options;
  const chosen = options[choice];
  const chosenOk = !chosen || chosen.ok;
  const previewing = preview?.proposalId === proposal.id;
  return (
    <section className="ag-proposal" aria-label="승인 대기 중인 제안">
      <div className="ag-proposal__head">
        <Sparkles className="et-ico et-ico--sm" aria-hidden="true" />
        <span className="ag-proposal__title">{proposal.summary}</span>
        <Badge tone="brand" size="sm">
          승인 대기
        </Badge>
      </div>
      {options.length > 0 && (
        <div className="ag-options" role="radiogroup" aria-label="선택지">
          {options.map((option, index) => {
            const summary = option.summary as unknown as OptionSummary;
            const errors = summary.new_issues.filter((i) => i.severity === "error");
            const warnings = summary.new_issues.filter((i) => i.severity !== "error");
            return (
              <label key={index} className="ag-option" data-checked={choice === index || undefined}>
                <input type="radio" name={`opt-${proposal.id}`} aria-label={option.label} checked={choice === index} onChange={() => onChoice(index)} />
                <span className="ag-option__body">
                  <span className="ag-option__label">{option.label}</span>
                  <span className="et-caption et-muted">{changeText(summary)}</span>
                  <span className="ag-option__badges">
                    {errors.length > 0 ? (
                      <Badge tone="danger" size="sm" icon={<CircleAlert className="et-ico" />}>
                        새 오류 {errors.length}
                      </Badge>
                    ) : (
                      <Badge tone="success" size="sm" icon={<Check className="et-ico" />}>
                        검증 통과
                      </Badge>
                    )}
                    {warnings.length > 0 && (
                      <Badge tone="warning" size="sm" icon={<TriangleAlert className="et-ico" />}>
                        새 경고 {warnings.length}
                      </Badge>
                    )}
                    {summary.resolved_issues.length > 0 && (
                      <Badge size="sm">해결 {summary.resolved_issues.length}</Badge>
                    )}
                  </span>
                  {summary.new_issues.length > 0 && (
                    <ul className="ag-issues">
                      {summary.new_issues.slice(0, 3).map((issue, i) => (
                        <li key={i}>
                          {issue.code} {issue.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      )}
      {proposal.simulate && (
        <Banner tone="info" compact icon={<Play className="et-ico" aria-hidden="true" />}>
          승인하면 {options.length ? "변경을 적용한 뒤 " : ""}시뮬레이션 {String((proposal.simulate as { run_count?: number }).run_count ?? 20)}회를 실행합니다.
        </Banner>
      )}
      {stale && (
        <Banner tone="warning" compact>
          제안 이후 배치안이 바뀌었습니다. 다시 지시해 주세요.
        </Banner>
      )}
      {!chosenOk && !stale && (
        <Banner tone="danger" compact>
          이 선택지는 새 배치 오류를 만들어 승인할 수 없습니다.
        </Banner>
      )}
      <div className="ag-proposal__actions">
        {options.length > 0 && (
          <Button
            size="sm"
            icon={previewing ? <EyeOff className="et-ico" /> : <Eye className="et-ico" />}
            aria-pressed={previewing}
            disabled={stale || acting}
            onClick={() => onPreview(previewing ? null : choice)}
          >
            {previewing ? "미리보기 끄기" : "미리보기"}
          </Button>
        )}
        <span className="ed-spacer" />
        <Button size="sm" variant="ghost" icon={<X className="et-ico" />} disabled={acting} onClick={onReject}>
          거절
        </Button>
        <Button size="sm" variant="primary" icon={<Check className="et-ico" />} loading={acting} disabled={stale || !chosenOk} onClick={onApprove}>
          승인
        </Button>
      </div>
    </section>
  );
}

const STATUS_TEXT: Record<string, string> = { approved: "승인함", rejected: "거절함", stale: "새 지시로 대체됨" };

export default function AgentPanel({
  layoutId,
  revision,
  preview,
  onPreview,
  onApplied,
  onBatch,
}: {
  layoutId: string;
  revision: number;
  preview: AgentPreview | null;
  onPreview: (next: AgentPreview | null) => void;
  onApplied: (next: LayoutOut, label: string) => void;
  onBatch: (batchId: string) => void;
}) {
  const toast = useToast();
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState<AgentSession | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [acting, setActing] = useState(false);
  const [choice, setChoice] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.allSettled([api.agentStatus(), api.latestAgentSession(layoutId)]).then(([availability, history]) => {
      if (!active) return;
      if (history.status === "fulfilled") setSession(history.value);
      if (availability.status === "rejected" || history.status === "rejected") {
        setStatus("error");
      } else {
        setStatus(availability.value.available ? "ready" : "unavailable");
      }
    });
    return () => {
      active = false;
    };
  }, [layoutId, attempt]);

  const pending = session?.proposals.find((p) => p.status === "pending") ?? null;
  const pendingId = pending?.id;
  useEffect(() => setChoice(0), [pendingId]);

  const send = useCallback(async () => {
    const trimmed = text.trim();
    if (!trimmed || sending || status !== "ready") return;
    setSending(true);
    onPreview(null);
    try {
      const current = session ?? (await api.createAgentSession(layoutId));
      const next = await api.sendAgentMessage(current.id, trimmed);
      setSession(next);
      setText("");
    } catch (caught) {
      if (caught instanceof ApiError && caught.status >= 500) {
        toast.error("AI가 지금 응답하지 않습니다. 잠시 후 다시 보내 주세요.");
      } else {
        toast.error(message(caught, "지시를 처리하지 못했습니다."));
      }
    } finally {
      setSending(false);
    }
  }, [text, sending, status, session, layoutId, toast, onPreview]);

  const showPreview = useCallback(
    async (proposal: AgentProposal, index: number | null) => {
      if (index === null) {
        onPreview(null);
        return;
      }
      const option = proposal.options[index];
      try {
        const out = await api.dryRun(layoutId, revision, option.commands as unknown as LayoutCommand[]);
        onPreview({ proposalId: proposal.id, option: index, label: option.label, doc: out.doc, report: out.report });
      } catch (caught) {
        toast.error(message(caught, "미리보기를 만들지 못했습니다."));
      }
    },
    [layoutId, revision, onPreview, toast],
  );

  const replace = (next: AgentProposal) => setSession((s) => (s ? { ...s, proposals: s.proposals.map((p) => (p.id === next.id ? next : p)) } : s));

  async function approve(proposal: AgentProposal) {
    setActing(true);
    try {
      const out = await api.approveProposal(proposal.id, revision, proposal.options.length ? choice : null);
      replace(out.proposal);
      onPreview(null);
      if (out.layout) onApplied(out.layout, proposal.options[choice]?.label ?? proposal.summary);
      if (out.batch_id) onBatch(out.batch_id);
      if (out.simulation_error) toast.error("변경은 적용했지만 시뮬레이션을 시작하지 못했습니다", { sub: out.simulation_error });
    } catch (caught) {
      toast.error(message(caught, "제안을 승인하지 못했습니다."));
      if (caught instanceof ApiError && caught.status === 409) {
        const latest = await api.latestAgentSession(layoutId).catch(() => null);
        if (latest) setSession(latest);
      }
    } finally {
      setActing(false);
    }
  }

  async function reject(proposal: AgentProposal) {
    setActing(true);
    try {
      replace(await api.rejectProposal(proposal.id));
      onPreview(null);
    } catch (caught) {
      toast.error(message(caught, "제안을 거절하지 못했습니다."));
    } finally {
      setActing(false);
    }
  }

  async function restart() {
    onPreview(null);
    try {
      setSession(await api.createAgentSession(layoutId));
    } catch (caught) {
      toast.error(message(caught, "새 대화를 시작하지 못했습니다."));
    }
  }

  const proposals = new Map((session?.proposals ?? []).map((p) => [p.id, p]));

  return (
    <div className="ag-panel">
      {status !== "ready" && (
        <p className="et-caption et-muted" role="status">
          {status === "loading" && "AI 지시를 불러오는 중…"}
          {status === "unavailable" && "지금은 AI 지시를 쓸 수 없습니다. 도면에서 가구를 직접 배치하세요."}
          {status === "error" && "AI 지시를 불러오지 못했습니다. 도면 편집은 계속할 수 있습니다."}
        </p>
      )}
      {status === "error" && (
        <div>
          <Button size="sm" onClick={() => {
            setStatus("loading");
            setAttempt((previous) => previous + 1);
          }}>
            다시 확인
          </Button>
        </div>
      )}
      {session && session.turns.length > 0 ? (
        <ol className="ag-log" aria-label="AI 지시 기록">
          {session.turns.map((turn) => {
            const proposal = turn.proposal_id ? proposals.get(turn.proposal_id) : undefined;
            return (
              <li key={turn.turn} className="ag-turn">
                <p className="ag-msg ag-msg--user">{turn.text}</p>
                <div className="ag-msg ag-msg--agent">
                  <p>{turn.reply || "답변이 없습니다."}</p>
                  <div className="ag-meta">
                    {!turn.grounded && (
                      <Badge tone="warning" size="sm" icon={<TriangleAlert className="et-ico" />} title="도구 결과에서 찾지 못한 수치입니다">
                        근거 확인 필요 · {turn.unsupported.join(", ")}
                      </Badge>
                    )}
                    {proposal && proposal.status !== "pending" && <Badge size="sm">{STATUS_TEXT[proposal.status] ?? proposal.status}</Badge>}
                    {turn.tools.length > 0 && <span className="et-caption et-muted">도구 {turn.tools.length}회</span>}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        status === "ready" && (
          <div className="ag-examples">
            <span className="et-caption et-muted">예시</span>
            {EXAMPLES.map((example) => (
              <button key={example} type="button" className="et-chip" onClick={() => setText(example)}>
                {example}
              </button>
            ))}
          </div>
        )
      )}
      {sending && (
        <p className="ag-working" role="status">
          <Spinner /> Claude가 배치안을 검토하는 중입니다. 1분쯤 걸릴 수 있습니다.
        </p>
      )}
      {pending && !sending && (
        <ProposalCard
          proposal={pending}
          revision={revision}
          choice={choice}
          onChoice={(index) => {
            setChoice(index);
            if (preview?.proposalId === pending.id) void showPreview(pending, index);
          }}
          preview={preview}
          onPreview={(index) => void showPreview(pending, index)}
          onApprove={() => void approve(pending)}
          onReject={() => void reject(pending)}
          acting={acting}
        />
      )}
      {status === "ready" && (
        <form
          className="ag-input"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <Textarea
            label="지시"
            rows={3}
            value={text}
            maxLength={2000}
            disabled={sending}
            placeholder="예: 입구 오른쪽에 안내판을 세워줘"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <div className="et-row">
            <span className="et-caption et-muted">Ctrl+Enter · 승인 전에는 배치안이 바뀌지 않습니다</span>
            <span className="ed-spacer" />
            {session && session.turns.length > 0 && <IconButton size="sm" icon={<MessageSquarePlus className="et-ico" />} label="새 대화" onClick={() => void restart()} />}
            <Button type="submit" size="sm" variant="primary" icon={<Send className="et-ico" />} loading={sending} disabled={!text.trim()}>
              보내기
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
