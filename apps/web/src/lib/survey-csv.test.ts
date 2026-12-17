import assert from "node:assert/strict";
import test from "node:test";
import { parseSurveyCsv } from "./survey-csv.ts";

test("부지 CSV에서 경계만 입력 순서로 고르고 반복한 마지막 점을 정리합니다", () => {
  const csv = "\uFEFFrole,x,y,z\nboundary,0,0,10\ninterior,1,1,10.5\nboundary,4,0,10\nboundary,0,4,10\nboundary,0,0,10\n";
  assert.deepEqual(parseSurveyCsv(csv, 10, "local", true), {points:[[0,0,0],[1,1,.5],[4,0,0],[0,4,0]],boundary_indices:[0,2,3]});
  assert.throws(()=>parseSurveyCsv(csv+"boundary,2,3,10",10,"local",true),/이미 닫힌/);
  assert.throws(()=>parseSurveyCsv(csv.trimEnd().replace(/0,0,10$/, "0,0,11"),10,"local",true),/겹칩니다/);
});

test("일반 지형 CSV와 부지 CSV 양식의 열 순서를 검사합니다", () => {
  assert.deepEqual(parseSurveyCsv('e,n,z\n"10",20,0\n11,21,0\n9,20,-1',0,"EPSG:5186").points[2],[9,20,-1]);
  assert.throws(()=>parseSurveyCsv("role,e,n,z\nboundary,12,14,0\ninterior,12,15,1",0,"EPSG:5179",true),/세 개 이상/);
  assert.throws(()=>parseSurveyCsv("role,lon,lat,z\nhole,126,37,0",0,"EPSG:4326",true),/구분/);
});
