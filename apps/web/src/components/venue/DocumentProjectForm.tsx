"use client";

import { ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { useToast } from "@/components/feedback/Toast";
import { Button, cx } from "@/components/ui/Button";
import { NumberBox, TextInput } from "@/components/ui/Form";
import { api, ApiError } from "@/lib/api";
import { venueTypeNames } from "./SizedProjectForm";

export default function DocumentProjectForm({ onCancel, expectedWorkspace, onTeamChanged, onBusyChange }: {
  onCancel?: () => void; expectedWorkspace: string | null; onTeamChanged: () => Promise<void>; onBusyChange?: (busy: boolean) => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState("");
  const [type, setType] = useState<string>("mixed");
  const [address, setAddress] = useState("");
  const [area, setArea] = useState("");
  const [capacity, setCapacity] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const previous = useRef<{ signature: string; id: string } | null>(null);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || submitting.current) return;
    submitting.current = true;
    setBusy(true); onBusyChange?.(true); setError("");
    try {
      const input = {
        name: name.trim(),
        venue_type: type,
        address,
        declared_area_m2: area ? Number(area) : null,
        declared_capacity: capacity ? Number(capacity) : null,
        floor_count: 1,
        permitted_uses: [],
        expected_workspace_id: expectedWorkspace,
      };
      const signature = JSON.stringify(input);
      if (previous.current?.signature !== signature) previous.current = { signature, id: crypto.randomUUID() };
      const venue = await api.createVenue({ ...input, request_id: previous.current.id });
      const firstVersion = venue.versions.find(version => version.number === 1);
      if (!firstVersion) throw new Error("처음 등록한 도면 버전을 확인할 수 없습니다. 다시 시도하세요.");
      toast.success(`${venue.name}을(를) 만들었습니다`, { sub: "도면·사진 입력 화면으로 이동합니다." });
      router.push(`/venue-versions/${firstVersion.id}`);
    } catch (caught) {
      if (caught instanceof ApiError && [401, 403, 409].includes(caught.status)) {
        try {
          await onTeamChanged();
          setError("저장할 팀과 편집 권한을 다시 확인한 뒤 등록하세요. 입력한 공간 정보는 이 화면에 보관했습니다.");
        } catch { setError("팀 정보를 확인하지 못했습니다. 연결을 확인한 뒤 다시 시도하세요."); }
      } else setError(caught instanceof Error ? caught.message : "공간을 만들지 못했습니다.");
      submitting.current = false; setBusy(false); onBusyChange?.(false);
    }
  }
  return <form className="mn-modal__body et-stack document-project" aria-label="도면으로 공간 등록" onSubmit={submit}>
      <TextInput label="공간 이름" required value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="예: 한강 호텔 테라스" />

      <div className="et-field">
        <span className="et-label">공간 유형</span>
        <div className="mn-type-grid" role="radiogroup" aria-label="공간 유형">
          {Object.entries(venueTypeNames).map(([id, label]) => <label key={id} className={cx("mn-type-card", type === id && "is-active")}>
            <input type="radio" name="venue-type" value={id} checked={type === id} onChange={() => setType(id)} />
            <strong>{label}</strong>
          </label>)}
        </div>
      </div>

      <TextInput label="주소 (선택)" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="서울시 OO구 OO로" />

      <div className="et-insp__pair">
        <div className="et-field">
          <label className="et-label" htmlFor="venue-area">
            대략적인 면적
          </label>
          <NumberBox id="venue-area" unit="㎡" value={area} onChange={setArea} placeholder="240" />
        </div>
        <div className="et-field">
          <label className="et-label" htmlFor="venue-capacity">
            공칭 수용 인원
          </label>
          <NumberBox id="venue-capacity" unit="명" value={capacity} onChange={setCapacity} placeholder="60" />
        </div>
      </div>

      {error && <p className="et-caption" role="alert">{error}</p>}
      <div className="mn-modal__foot">
        {onCancel && <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>취소</Button>}
        <Button variant="primary" type="submit" icon={<ArrowRight className="et-ico et-ico--sm" />} loading={busy} disabled={!name.trim()}>
          {busy ? "생성 중…" : "만들고 도면 입력하기"}
        </Button>
      </div>
    </form>;
}
