"use client";

import { FileText, X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { Button, IconButton } from "@/components/ui/Button";

/** 도면 형식별 업로드 조건. 업로드 버튼 옆 "업로드 주의사항"과 시작 카드에서 엽니다. */
export const PLAN_FORMATS = [
  {
    name: "DXF",
    grade: "가장 정확",
    gets: "실제 단위 좌표, 실 외곽선. 배율 맞추기가 필요 없습니다.",
    checks: ["원본 좌표로 설치 도면을 받으려면 XY 평면과 단위(mm, cm, m, in, ft)를 지정", "외부 참조(xref)는 바인드", "한 파일에 한 층", "치수·실 이름 레이어를 끄지 않기"],
  },
  {
    name: "벡터 PDF",
    grade: "정확",
    gets: "CAD에서 바로 내보낸 PDF는 선명한 밑그림과 실 외곽선을 얻고, 축척 표기(예: 1:200)가 있으면 배율을 자동으로 맞춥니다.",
    checks: ["스캔본이 아닌 CAD 내보내기 PDF", "한 쪽에 한 층", "축척 표기 또는 가로·세로 치수가 각각 하나 이상"],
  },
  {
    name: "이미지 (PNG·JPG, 스캔 PDF)",
    grade: "보통",
    gets: "밑그림으로 쓰고, 치수를 아는 구간을 찍어 배율을 맞춘 뒤 벽을 따라 그립니다.",
    checks: ["긴 변 2,000px 이상 또는 300dpi 스캔", "정면에서 찍거나 스캔(비스듬한 휴대폰 사진은 피하기)", "가로·세로 치수가 각각 하나 이상 보이기"],
  },
] as const;

export const NO_PLAN_TEXT = "도면이 없으면 줄자로 가로·세로와 출입구 위치·폭을 재서 바로 등록할 수 있습니다. 이 값만으로 Basic 등급이 됩니다.";

export function UploadGuide({ onClose }: { onClose: () => void }) {
  const titleId = useId();
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => previous?.focus?.();
  }, []);

  return (
    <div className="et-scrim" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="et-modal tr-guide" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={(event) => event.key === "Escape" && onClose()}>
        <div className="et-modal__head">
          <span className="et-modal__icon et-modal__icon--brand" aria-hidden="true">
            <FileText className="et-ico" />
          </span>
          <h2 className="et-modal__title" id={titleId}>
            도면 업로드 주의사항
          </h2>
          <IconButton size="sm" className="tr-guide__x" icon={<X className="et-ico" />} label="닫기" onClick={onClose} />
        </div>
        <div className="et-modal__body tr-guide__body">
          <p style={{ margin: 0 }}>정확한 순서대로 DXF, 벡터 PDF, 이미지를 받습니다. 원본이 여러 형식이면 위쪽 형식을 올려 주세요.</p>
          {PLAN_FORMATS.map((format) => (
            <section key={format.name} className="tr-guide__item">
              <div className="et-row">
                <strong>{format.name}</strong>
                <span className="et-caption et-muted">{format.grade}</span>
              </div>
              <p className="et-caption" style={{ margin: "2px 0 4px" }}>
                {format.gets}
              </p>
              <ul>
                {format.checks.map((check) => (
                  <li key={check}>{check}</li>
                ))}
              </ul>
              {format.name === "DXF" && <a href="/api/v1/examples/plans/hall-cm.dxf" download>12 × 8m 연회 홀 예제 DXF 받기 (cm)</a>}
            </section>
          ))}
          <p className="et-caption et-muted" style={{ margin: 0 }}>
            DWG는 바로 읽지 못합니다. CAD에서 DXF로 내보내 주세요. 해상도가 낮거나 스캔본이어도 올릴 수는 있지만, 정확도가 떨어진다는 경고가 표시됩니다.
          </p>
          <p className="et-caption et-muted" style={{ margin: 0 }}>
            {NO_PLAN_TEXT}
          </p>
        </div>
        <div className="et-modal__foot">
          <Button ref={close} onClick={onClose}>
            닫기
          </Button>
        </div>
      </div>
    </div>
  );
}
