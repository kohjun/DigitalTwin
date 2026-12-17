import Link from "next/link";
import "./event-workflow.css";

type Props = {
  editor: string; operations: string; result?: string;
  active: "layout" | "event" | "report";
  openLayout?: () => void; openEvent?: () => void;
  running?: boolean; stale?: boolean;
};

export default function EventWorkflow({ editor, operations, result, active, openLayout, openEvent, running, stale }: Props) {
  const layoutStep = active === "layout" ? "step" : undefined;
  const eventStep = active === "event" ? "step" : undefined;
  return <nav className="event-workflow" aria-label="행사 작업 단계">
    {openLayout ? <button type="button" aria-current={layoutStep} onClick={openLayout}>배치 편집</button> :
      <Link href={editor}>배치 편집</Link>}
    {openEvent ? <button type="button" aria-current={eventStep} onClick={openEvent}>행사 운영</button> :
      <Link href={operations}>행사 운영</Link>}
    {active === "report" ? <span aria-current="step">결과 분석</span> :
      result ? <Link href={result}>{stale ? "이전 결과" : "결과 분석"}</Link> :
      <span aria-disabled="true" title="시뮬레이션을 마치면 결과를 분석할 수 있습니다.">{running ? "분석 중" : "결과 분석"}</span>}
  </nav>;
}
