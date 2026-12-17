import type { SiteSurveyDraft, SurveyReference } from "./api";

export type SurveySource = "local" | SurveyReference["crs"];

export function surveyHeader(source: SurveySource, site = false) {
  const axes = source === "local" ? "x,y,z" : source === "EPSG:4326" ? "lon,lat,z" : "e,n,z";
  return (site ? "role," : "") + axes;
}

export function parseSurveyCsv(csv: string, elevation: number, source: SurveySource, site = false) {
  const points: SiteSurveyDraft["points"] = [], boundary: number[] = [];
  const seen = new Set<string>();
  const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  const header = surveyHeader(source, site);
  let closed = false;
  for (const [i, line] of csv.trim().split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const values = line.trim().split(/[,\t]/).map(cell => cell.trim().replace(/^"(.*)"$/, "$1"));
    if (i === 0 && values.join(",").toLowerCase() === header) continue;
    const role = site ? values.shift()?.toLowerCase() : undefined;
    if (site && role !== "boundary" && role !== "interior")
      throw Error((i + 1) + "행의 구분을 boundary(경계점) 또는 interior(지형점)로 입력하세요.");
    if (values.length !== 3 || !values.every(s => number.test(s) && Number.isFinite(Number(s))))
      throw Error((i + 1) + "행을 확인하세요. 첫 줄은 " + header + "이고, 좌표는 같은 순서의 숫자 세 개입니다.");
    const [x, y, rawZ] = values.map(Number), z = rawZ - elevation;
    const key = x + "," + y;
    if (role === "boundary" && closed) throw Error((i + 1) + "행의 경계점이 이미 닫힌 외곽선 뒤에 있습니다.");
    if (seen.has(key)) {
      const first = points[boundary[0]];
      if (role === "boundary" && boundary.length >= 3 && first[0] === x && first[1] === y && first[2] === z) {
        closed = true;
        continue;
      }
      throw Error((i + 1) + "행의 X·Y 좌표가 앞선 측량점과 겹칩니다.");
    }
    if (role === "boundary") boundary.push(points.length);
    seen.add(key);
    points.push([x, y, z]);
    if (points.length > 2048) throw Error("측량점은 최대 2,048개까지 입력할 수 있습니다.");
  }
  if (site && boundary.length < 3) throw Error("부지 둘레 순서로 경계점을 세 개 이상 입력하세요.");
  if (points.length < 3) throw Error("측량점은 3개에서 2,048개까지 입력할 수 있습니다.");
  return {points, boundary_indices: boundary};
}

export function readSurveyFile(file: File) {
  if (file.size > 1024 ** 2) throw Error("측량 CSV는 1 MiB 이하로 준비하세요.");
  return file.text();
}

export function readSurveyReference(data: FormData): SurveyReference {
  const value = (name: string) => {
    const raw = data.get(name);
    if (typeof raw !== "string" || !raw.trim() || !Number.isFinite(Number(raw))) throw Error("기준점 좌표와 회전각을 입력하세요.");
    return Number(raw);
  };
  return { crs: data.get("referenceCrs") as SurveyReference["crs"], anchor: [value("first"), value("second")],
    local_m: [value("localX"), value("localY")], rotation_deg: value("angle") };
}
