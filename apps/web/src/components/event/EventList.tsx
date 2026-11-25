"use client";

import { CalendarDays, CircleAlert, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useToast } from "@/components/feedback/Toast";
import { AppBar } from "@/components/ui/AppBar";
import { Button, LinkButton } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Data";
import { NumberBox, Select, TextInput } from "@/components/ui/Form";
import { Banner, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { Card } from "@/components/ui/Surface";
import { ApiError, api } from "@/lib/api";
import type { EventOut, EventTypeOut, VenueOut } from "@/lib/api";


export default function EventList() {
  const router = useRouter();
  const toast = useToast();
  const [events, setEvents] = useState<EventOut[] | null>(null);
  const [venues, setVenues] = useState<VenueOut[]>([]);
  // 행사 종류와 참가자 유형 템플릿은 서버(edt_domain.event_templates)가 정합니다.
  const [types, setTypes] = useState<EventTypeOut[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: "", version: "", type: "festival", date: "", start: "14:00", end: "18:00", participants: "100", staff: "10" });

  useEffect(() => {
    Promise.all([api.listEvents(), api.listVenues(), api.listEventTypes()])
      .then(([loadedEvents, loadedVenues, loadedTypes]) => {
        setEvents(loadedEvents);
        setVenues(loadedVenues);
        setTypes(loadedTypes);
      })
      .catch(() => setLoadError("API 서버에 연결하지 못했습니다. 서버가 실행 중인지 확인하세요."));
  }, []);

  const options = useMemo(
    () => venues.flatMap((venue) => venue.versions.filter((v) => v.status === "approved").map((v) => ({ id: v.id, label: `${venue.name} v${v.number} (${v.fidelity_tier === "standard" ? "Standard" : "Basic"})` }))),
    [venues],
  );
  const version = form.version || options[0]?.id || "";
  const typeLabel = useMemo(() => Object.fromEntries(types.map((t) => [t.id, t.label])), [types]);
  const chosen = types.find((t) => t.id === form.type);
  const typeHelp = chosen
    ? `${chosen.summary}${chosen.profiles.length > 1 ? ` 참가자 유형: ${chosen.profiles.map((p) => `${p.label} ${Math.round(p.share * 100)}%`).join(", ")}.` : ""}`
    : "유형마다 행동 모델 기본값이 다릅니다.";
  const timeError = form.start && form.end && form.end <= form.start ? "종료는 시작보다 늦어야 합니다" : null;
  const participantsError = form.participants && (!Number.isInteger(Number(form.participants)) || Number(form.participants) < 1) ? "1명 이상의 정수로 적으세요" : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (timeError || participantsError) return;
    setBusy(true);
    try {
      const created = await api.createEvent({
        venue_version_id: version,
        name: form.name,
        event_type: form.type,
        event_date: form.date,
        starts_at: form.start,
        ends_at: form.end,
        expected_participants: Number(form.participants),
        staff_count: Number(form.staff),
        flow_mode: "free",
      });
      toast.success(`${created.name}을(를) 만들었습니다`, { sub: "배치 편집기로 이동합니다." });
      router.push(`/layouts/${created.layouts[0].id}`);
    } catch (caught) {
      toast.error(caught instanceof ApiError ? caught.message : "행사를 만들지 못했습니다.");
      setBusy(false);
    }
  }

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  return (
    <div className="rs-shell">
      <AppBar current="events" />
      <main className="ap-main">
        <div className="ap-head">
          <div>
            <h1 className="t-display" style={{ margin: 0 }}>
              행사
            </h1>
            <p className="et-muted" style={{ margin: "4px 0 0" }}>
              승인된 공간에 행사 배치안을 만들고, 시뮬레이션과 현장 검증을 이어 갑니다.
            </p>
          </div>
        </div>
        {loadError && <EmptyState tone="error" icon={<CircleAlert className="et-ico" />} title="행사 목록을 불러오지 못했습니다" text={loadError} />}
        {!loadError && (
          <div className="ap-grid">
            {events === null ? (
              <PageSkeleton rows={3} />
            ) : events.length === 0 ? (
              <Card>
                <EmptyState icon={<CalendarDays className="et-ico" />} title="아직 행사가 없습니다" text="오른쪽 폼에서 첫 행사를 만들면 배치 편집기가 열립니다." />
              </Card>
            ) : (
              <Card flush>
                <div className="et-table-wrap rs-flush">
                  <table className="et-table">
                    <thead>
                      <tr>
                        <th>행사</th>
                        <th>공간</th>
                        <th className="n">날짜</th>
                        <th>유형</th>
                        <th className="n">예상 인원</th>
                        <th className="n">배치안</th>
                        <th>바로 가기</th>
                      </tr>
                    </thead>
                    <tbody>
                      {events.map((item) => (
                        <tr key={item.id}>
                          <td>
                            <Link className="et-link" href={`/layouts/${item.layouts[0].id}`}>
                              {item.name}
                            </Link>
                          </td>
                          <td>
                            {item.venue_name} {item.venue_tier && <Badge size="sm" tone="info">{item.venue_tier === "standard" ? "Standard" : "Basic"}</Badge>}
                          </td>
                          <td className="n">{item.event_date}</td>
                          <td>{typeLabel[item.event_type] ?? item.event_type}</td>
                          <td className="n">{item.expected_participants}명</td>
                          <td className="n">{item.layouts.length}개</td>
                          <td>
                            <span className="et-row">
                              <LinkButton href={`/events/${item.id}/compare`}>비교</LinkButton>
                              <LinkButton href={`/events/${item.id}/validation`}>현장 검증</LinkButton>
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            )}

            <Card title="새 행사">
              <form className="et-stack" onSubmit={submit}>
                {options.length === 0 && <Banner tone="warning" compact>승인된 공간이 있어야 행사를 만들 수 있습니다.</Banner>}
                <TextInput label="행사 이름" required value={form.name} onChange={set("name")} />
                <Select label="공간" help="승인된 공간만 고를 수 있습니다." value={version} onChange={set("version")} required>
                  {options.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </Select>
                <Select label="행사 유형" help={typeHelp} value={form.type} onChange={set("type")}>
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </Select>
                <TextInput label="날짜" required type="date" value={form.date} onChange={set("date")} />
                <div className="et-insp__pair">
                  <TextInput label={chosen?.start_means ?? "시작"} required type="time" value={form.start} onChange={set("start")} />
                  <TextInput label="종료" required type="time" value={form.end} onChange={set("end")} error={timeError} />
                </div>
                <div className="et-insp__pair">
                  <div className="et-field">
                    <label className="et-label" htmlFor="event-participants">
                      예상 참가자
                    </label>
                    <NumberBox id="event-participants" unit="명" value={form.participants} invalid={Boolean(participantsError)} onChange={(v) => setForm({ ...form, participants: v })} />
                    {participantsError && <span className="et-err">{participantsError}</span>}
                  </div>
                  <div className="et-field">
                    <label className="et-label" htmlFor="event-staff">
                      운영진
                    </label>
                    <NumberBox id="event-staff" unit="명" value={form.staff} onChange={(v) => setForm({ ...form, staff: v })} />
                  </div>
                </div>
                <Button variant="primary" type="submit" icon={<Plus className="et-ico" />} loading={busy} disabled={busy || options.length === 0 || Boolean(timeError || participantsError)}>
                  {busy ? "만드는 중" : "행사 만들고 배치 시작"}
                </Button>
              </form>
            </Card>
          </div>
        )}
      </main>
    </div>
  );
}
