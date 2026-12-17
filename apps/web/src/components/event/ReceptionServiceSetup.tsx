import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { DemandPlan, LayoutCommand, LayoutDoc } from "@/lib/api";
import ServiceForm from "./ServiceForm";

export default function ReceptionServiceSetup({ doc, demand, disabled, save, onEditingChange }: {
  doc: LayoutDoc;
  demand: DemandPlan | null;
  disabled: boolean;
  save: (commands: LayoutCommand[], label?: string) => Promise<boolean>;
  onEditingChange: (editing: boolean) => void;
}) {
  const [deskId, setDeskId] = useState("");
  const [editing, setEditing] = useState(false);
  const desks = doc.objects.filter(item => item.type === "reception");
  const desk = desks.find(item => item.id === deskId) ?? desks[0];
  const formOpen = Boolean(desk && editing);
  useEffect(() => {
    onEditingChange(formOpen);
    return () => onEditingChange(false);
  }, [formOpen, onEditingChange]);
  if (!desk) return null;
  const service = desk.service;
  const current = service?.mode === "servers" ? `개별 창구 ${service.units}곳` :
    service?.mode === "batch" ? "여러 명 동시 접수" : "개방형";
  return <section className="et-stack" aria-label="접수 창구">
    {desks.length > 1 && <label className="et-label">설정할 접수대
      <select className="et-select" value={desk.id} disabled={disabled} onChange={e => setDeskId(e.target.value)}>
        {desks.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
      </select>
    </label>}
    <strong className="et-label">{desk.label} · {current}</strong>
    {service?.mode !== "servers" && <p className="et-caption et-muted">대기·접수 시간 비교에는 개별 창구가 필요합니다.</p>}
    <Button size="sm" aria-expanded={editing} disabled={disabled || !demand} onClick={() => setEditing(v => !v)}>
      {editing ? "저장 없이 닫기" : "접수 창구 설정"}
    </Button>
    {editing && <fieldset className="event-desk-fields" disabled={disabled}>
      <legend className="et-sr">접수 설정</legend>
      <p className="et-caption et-muted">접수 시간은 시뮬레이션에 쓸 예상값입니다.</p>
      <ServiceForm key={desk.id + "/" + (service?.mode ?? "default")} item={desk} doc={doc} demand={demand}
        receptionSetup onCommands={async (commands, label) => {
          if (commands.length === 0 || await save(commands, label ?? "접수 설정을 저장했습니다")) setEditing(false);
        }} />
    </fieldset>}
  </section>;
}
