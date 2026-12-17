import { surveyContours, type SurveyMesh } from "@/lib/survey-terrain";

type Point = [number, number];
const identity = (point: Point) => point;
export function SurveyContours({ survey, project = identity }: { survey: SurveyMesh; project?: (point: Point) => Point }) {
  return <g fill="none" stroke="#52684c" pointerEvents="none" opacity=".85">
    {surveyContours(survey).lines.map(({ height, segments }) => <path key={height}
      strokeWidth=".9" vectorEffect="non-scaling-stroke"
      d={segments.map(([a, b]) => "M" + project(a).join(",") + "L" + project(b).join(",")).join(" ")}>
      <title>층 기준 {Number(height.toFixed(3))} m</title>
    </path>)}
  </g>;
}
