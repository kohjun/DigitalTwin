"""Check local, de-identified Phase 14 evidence. Never connects to a service or changes state."""

import argparse
import json
from datetime import datetime
from itertools import pairwise
from math import isfinite
from pathlib import Path

# Operators enter a reference to a reviewed test run, not a secret or a customer identifier.
EVIDENCE = {
    "beta": ("tenant_isolation", "real_phone_slow_link", "mail_invite_reset", "upload_limits",
             "restore_isolated", "edition_reopen"),
    "field": ("observation_window", "congestion_map", "exit_flow", "validation_review"),
    "public": ("migration", "domain_tls", "login_share_return", "backup_and_job_alerts"),
    "payments": ("checkout_return", "decline_retry", "duplicate_callback", "lost_response_lookup",
                 "slot_conflict", "refund_and_settlement_review"),
}
REQUIRES = {"beta": (), "field": (), "public": ("beta",), "payments": ("beta", "public")}


def template() -> dict:
    data = {name: {"checks": {key: {"passed": False, "record": ""} for key in keys}}
            for name, keys in EVIDENCE.items()}
    data["beta"]["restore_seconds"] = None
    data["field"].update(mode="field", reception_report={}, predicted_exit_s=None, observed_exit_s=None,
                         predicted_congestion_areas=None, observed_congestion_areas=None)
    data["payments"].update(mode="off", provider=[], reservations=[])
    return data


def obj(value):
    return value if isinstance(value, dict) else {}


def rows(value):
    return value if isinstance(value, list) else []


def text(value):
    return isinstance(value, str) and bool(value.strip())


def seconds(value):
    try:
        return type(value) in (int, float) and 0 <= value and isfinite(value)
    except OverflowError:
        return False


def valid_count(value):
    return type(value) is int and value > 0


def field_report(section, issues):
    report = obj(section.get("reception_report"))
    if section.get("mode") != "field" or report.get("synthetic") is not False:
        issues.append("연습·합성 표본은 현장 근거로 쓸 수 없습니다.")
    if report.get("blind") is not True or report.get("stale") is not False:
        issues.append("행사 전 고정한 예측과 현재 표본이 필요합니다.")
    if not valid_count(report.get("run_count")):
        issues.append("완료한 예측 실행을 확인하세요.")
    stations = rows(report.get("stations"))
    seen = set()
    results = []
    if not stations:
        issues.append("접수대 비교 자료가 없습니다.")
    for index, entry in enumerate(stations, 1):
        station = obj(entry)
        key = station.get("station_id")
        if not text(key) or key in seen:
            issues.append(f"접수대 {index}의 식별자가 없거나 중복됩니다.")
            continue
        seen.add(key)
        result = {"station_index": index}
        for name, label in (("wait", "대기"), ("service", "접수")):
            metric = obj(station.get(name))
            count, observed, predicted = (metric.get(k) for k in ("samples", "observed", "predicted"))
            if not (valid_count(count) and seconds(predicted) and seconds(observed)):
                issues.append(f"접수대 {index}의 {label} 비교 표본이 부족합니다.")
                continue
            result[name] = {"samples": count, "observed_s": observed, "predicted_s": predicted,
                            "difference_s": round(observed - predicted, 1)}
        if ("wait" in result and "service" in result and
                result["service"]["samples"] > result["wait"]["samples"]):
            issues.append(f"접수대 {index}의 종료 표본 수가 대기 표본 수보다 큽니다.")
        results.append(result)
    out = {"stations": results, "excluded_samples": report.get("excluded_samples")}
    if type(out["excluded_samples"]) is not int or out["excluded_samples"] < 0:
        issues.append("비교에서 제외한 표본 수를 확인하세요.")
        out["excluded_samples"] = None
    predicted, observed = section.get("predicted_exit_s"), section.get("observed_exit_s")
    if seconds(predicted) and seconds(observed):
        out["exit_difference_s"] = round(observed - predicted, 1)
    else:
        issues.append("같은 기준으로 관측한 퇴장 시간과 예측값이 필요합니다.")
    areas = [section.get(k) for k in ("predicted_congestion_areas", "observed_congestion_areas")]
    if all(isinstance(values, list) and all(map(text, values)) for values in areas):
        planned, actual = map(set, areas)
        out["congestion_areas"] = {"both": len(planned & actual), "predicted_only": len(planned - actual),
                                   "observed_only": len(actual - planned)}
    else:
        issues.append("같은 도면의 혼잡 구역 코드를 확인하세요.")
    return out


def timestamp(value):
    try:
        parsed = datetime.fromisoformat(value)
        if parsed.tzinfo is not None:
            return parsed
    except (TypeError, ValueError):
        pass
    return None


def orders(section, name, issues):
    ledger = {}
    slots = {}
    label = "결제사" if name == "provider" else "예약"
    for index, raw in enumerate(rows(section.get(name)), 1):
        row = obj(raw)
        tag = f"{label} {index}행"
        order = row.get("order")
        if not text(order) or order in ledger:
            issues.append(f"{tag}의 주문 번호가 없거나 중복됩니다.")
            continue
        amount, refund, net = (row.get(k) for k in ("amount_krw", "refund_krw", "net_krw"))
        if not (valid_count(amount) and type(refund) is int and 0 <= refund <= amount
                and type(net) is int and amount - refund == net):
            issues.append(f"{tag}의 승인액·환불액·수수료 차감 전 잔액을 확인하세요.")
            continue
        if row.get("status") != ("refunded" if net == 0 else "paid"):
            issues.append(f"{tag}의 승인 또는 전액 환불이 확정되지 않았습니다.")
            continue
        ledger[order] = (amount, refund, net)
        if name != "reservations" or net == 0:
            continue
        venue = row.get("space")
        start, end = timestamp(row.get("starts_at")), timestamp(row.get("ends_at"))
        if not text(venue) or start is None or end is None or start >= end:
            issues.append(f"{tag}의 장소와 예약 시간대를 확인하세요.")
            continue
        slots.setdefault(venue, []).append((start, end))
    for bookings in slots.values():
        bookings.sort()
        if any(first[1] > second[0] for first, second in pairwise(bookings)):
            issues.append("같은 장소의 승인된 예약 시간이 겹칩니다.")
    return ledger


def payment_report(section, issues):
    if section.get("mode") != "test":
        issues.append("결제사 시험 상점에서 수집한 대조 자료가 필요합니다.")
    provider = orders(section, "provider", issues)
    internal = orders(section, "reservations", issues)
    missing = len(provider.keys() ^ internal.keys())
    mismatch = sum(provider[k] != internal[k] for k in provider.keys() & internal.keys())
    if missing or mismatch:
        issues.append("결제사와 내부 주문의 누락 또는 금액 차이가 있습니다.")
    if not any(net > 0 for _, _, net in provider.values()):
        issues.append("승인된 시험 결제 기록이 필요합니다.")
    if not any(refund > 0 for _, refund, _ in provider.values()):
        issues.append("시험 환불 기록이 필요합니다.")
    return {"provider_orders": len(provider), "reservation_orders": len(internal),
            "missing_orders": missing, "amount_mismatches": mismatch}


def check(data):
    out = {}
    for group, checks in EVIDENCE.items():
        section = obj(obj(data).get(group))
        proofs = obj(section.get("checks"))
        missing = []
        for name in checks:
            case = obj(proofs.get(name))
            if case.get("passed") is not True or not text(case.get("record")):
                missing.append(name)
        issues = []
        metrics = {}
        if group == "beta":
            value = section.get("restore_seconds")
            if not seconds(value) or value == 0:
                issues.append("격리 환경에서 백업을 실제 복원한 시간을 입력하세요.")
            else:
                metrics["restore_seconds"] = value
        if group == "field":
            metrics = field_report(section, issues)
        if group == "payments":
            metrics = payment_report(section, issues)
        requires = [name for name in REQUIRES[group] if out[name]["status"] != "reviewable"]
        out[group] = {"status": "blocked" if missing or issues or requires else "reviewable",
                      "missing_checks": missing, "blocked_by": requires, "issues": issues, "metrics": metrics}
    return out


def unique(entries):
    result = {}
    for key, value in entries:
        if key in result:
            raise ValueError("JSON 항목이 중복되었습니다.")
        result[key] = value
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--template", action="store_true", help="검토 전 빈 양식 출력")
    source.add_argument("--evidence", type=Path, help="로컬 검토 자료 JSON")
    parser.add_argument("--gate", choices=[*EVIDENCE, "all"], default="all")
    args = parser.parse_args()
    if args.template:
        print(json.dumps(template(), ensure_ascii=False, indent=2))
        return 0
    try:
        data = json.loads(args.evidence.read_text(encoding="utf-8-sig"), object_pairs_hook=unique)
    except (OSError, ValueError, RecursionError):
        parser.error("UTF-8 검토 자료를 열 수 없거나 JSON 항목이 잘못되었습니다.")
    report = check(data)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    targets = EVIDENCE if args.gate == "all" else [args.gate]
    return int(any(report[name]["status"] != "reviewable" for name in targets))


if __name__ == "__main__":
    raise SystemExit(main())
