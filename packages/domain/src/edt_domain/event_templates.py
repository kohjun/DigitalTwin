"""행사 종류별 템플릿(docs/05 B2 확장). 행사를 만들 때 고르는 종류마다 참가자 유형, 도착·퇴장 분포, 기본 일정을 정합니다.

모든 값은 현장 관찰 전 가정값이며(source="default") 현장 검증에서 보정합니다. 호스트는 템플릿을 고른 뒤 비율과
일정만 고치면 됩니다. 종류 id는 저장된 행사·보정 모델과 맞물리므로 바꾸지 않습니다(라벨만 바꿉니다).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field

from .schema import BreakWindow, NormalDist, Profile, Program, TriangularDist, clock_to_s


def _tri(low: float, mode: float, high: float) -> TriangularDist:
    return TriangularDist(dist="triangular", min=low, mode=mode, max=high)


def _speed(mean: float, sd: float, low: float, high: float) -> NormalDist:
    return NormalDist(dist="normal", mean=mean, sd=sd, min=low, max=high)


def generic_profiles() -> list[Profile]:
    """유형 템플릿이 없는 행사(네트워킹·파티·게임)의 단일 유형."""
    return [
        Profile(
            id="general",
            share=1.0,
            speed_mps=_speed(1.2, 0.2, 0.6, 1.8),
            visit_probability={},
            revisit_probability=0.1,
            rest_probability=0.3,
            patience_s=_tri(300, 900, 1800),
            source="default",
        )
    ]


def expo_profiles() -> list[Profile]:
    """박람회 참가자 유형 템플릿(docs/05 B2).

    - 바이어: 목적 부스 위주로 짧게 머물고, 업계 태그 부스에 더 끌리며 발표 세션을 챙깁니다.
    - 일반 관람객: 넓게 둘러보며 오래 머뭅니다.
    - 가족: 체험·먹거리에 끌리고 공연·추첨을 좋아하며, 걸음이 느리고 일행이 큽니다.
    """
    return [
        Profile(
            id="buyer",
            label="바이어",
            share=0.2,
            speed_mps=_speed(1.3, 0.15, 0.8, 1.8),
            visit_probability={},
            revisit_probability=0.05,
            rest_probability=0.1,
            patience_s=_tri(180, 600, 1200),
            source="default",
            stay_min=_tri(45, 75, 120),
            interests={"업계": 1.6, "체험": 0.6, "먹거리": 0.5, "굿즈": 0.5},
            session_interest={
                "keynote": 1.4,
                "workshop": 1.2,
                "performance": 0.3,
                "draw": 0.4,
                "ceremony": 0.8,
            },
            arrive_for_sessions=0.6,
            group_size={"1": 0.6, "2": 0.4},
        ),
        Profile(
            id="general",
            label="일반 관람객",
            share=0.65,
            speed_mps=_speed(1.2, 0.2, 0.6, 1.8),
            visit_probability={},
            revisit_probability=0.1,
            rest_probability=0.3,
            patience_s=_tri(300, 900, 1800),
            source="default",
            stay_min=_tri(60, 110, 180),
            arrive_for_sessions=0.3,
            group_size={"1": 0.35, "2": 0.45, "3": 0.2},
        ),
        Profile(
            id="family",
            label="가족",
            share=0.15,
            speed_mps=_speed(1.0, 0.15, 0.6, 1.4),
            visit_probability={},
            revisit_probability=0.15,
            rest_probability=0.5,
            patience_s=_tri(240, 600, 1200),
            source="default",
            stay_min=_tri(60, 100, 150),
            interests={"체험": 1.6, "먹거리": 1.4, "업계": 0.5},
            session_interest={"performance": 1.5, "draw": 1.5, "keynote": 0.3, "workshop": 1.2},
            arrive_for_sessions=0.3,
            group_size={"3": 0.4, "4": 0.45, "5": 0.15},
        ),
    ]


def conference_profiles() -> list[Profile]:
    """컨퍼런스·세미나 참가자 유형 템플릿.

    - 등록 청중: 세션 시각에 맞춰 오고 대부분의 세션에 앉아 있으며 끝날 때까지 남습니다. 쉬는 시간에 먹거리·휴게로 몰립니다.
    - 네트워킹 참가자: 세션은 골라 듣고 후원 부스·먹거리 주변에서 사람을 만납니다.
    - 부분 참석: 듣고 싶은 세션 하나 전후로만 머뭅니다.
    """
    return [
        Profile(
            id="attendee",
            label="등록 청중",
            share=0.7,
            speed_mps=_speed(1.2, 0.15, 0.7, 1.7),
            visit_probability={},
            revisit_probability=0.05,
            rest_probability=0.3,
            patience_s=_tri(180, 480, 900),
            source="default",
            interests={"업계": 1.0, "체험": 0.6, "굿즈": 0.6},
            session_interest={
                "keynote": 1.15,
                "workshop": 1.0,
                "ceremony": 1.0,
                "performance": 0.6,
                "draw": 0.8,
            },
            arrive_for_sessions=0.85,
            group_size={"1": 0.7, "2": 0.3},
        ),
        Profile(
            id="networker",
            label="네트워킹 참가자",
            share=0.2,
            speed_mps=_speed(1.25, 0.15, 0.8, 1.8),
            visit_probability={},
            revisit_probability=0.2,
            rest_probability=0.2,
            patience_s=_tri(180, 420, 900),
            source="default",
            stay_min=_tri(90, 150, 240),
            interests={"업계": 1.5, "먹거리": 1.2, "체험": 0.8},
            session_interest={"keynote": 0.7, "workshop": 0.5, "ceremony": 0.6},
            arrive_for_sessions=0.5,
            max_sessions=2,
            group_size={"1": 0.8, "2": 0.2},
        ),
        Profile(
            id="partial",
            label="부분 참석",
            share=0.1,
            speed_mps=_speed(1.3, 0.15, 0.8, 1.8),
            visit_probability={},
            revisit_probability=0.0,
            rest_probability=0.1,
            patience_s=_tri(120, 300, 600),
            source="default",
            stay_min=_tri(40, 70, 120),
            interests={"업계": 0.8, "먹거리": 0.5, "체험": 0.4, "굿즈": 0.4},
            session_interest={"keynote": 1.2, "workshop": 1.2, "ceremony": 0.3},
            arrive_for_sessions=0.95,
            max_sessions=1,
            group_size={"1": 1.0},
        ),
    ]


def concert_profiles() -> list[Profile]:
    """공연·콘서트 참가자 유형 템플릿.

    - 관객: 공연 집결 시각에 맞춰 오고 공연이 끝나면 곧바로 한꺼번에 나갑니다(퇴장 몰림).
    - 팬·굿즈 구매: 게이트가 열리자마자 와서 굿즈(MD) 부스에 오래 줄을 섭니다.
    - 동반 관객: 아이·어르신과 함께 와서 걸음이 느리고 휴게 시설을 자주 씁니다.
    """
    return [
        Profile(
            id="audience",
            label="관객",
            share=0.75,
            speed_mps=_speed(1.2, 0.2, 0.6, 1.8),
            visit_probability={},
            revisit_probability=0.05,
            rest_probability=0.2,
            patience_s=_tri(300, 600, 1200),
            source="default",
            interests={"굿즈": 1.0, "먹거리": 0.8, "체험": 0.6, "업계": 0.3},
            session_interest={"performance": 1.05, "ceremony": 0.8, "draw": 0.8},
            arrive_for_sessions=0.85,
            group_size={"1": 0.2, "2": 0.6, "3": 0.1, "4": 0.1},
            after_session_min=_tri(0, 3, 12),
        ),
        Profile(
            id="fan",
            label="팬·굿즈 구매",
            share=0.2,
            speed_mps=_speed(1.25, 0.15, 0.8, 1.8),
            visit_probability={},
            revisit_probability=0.25,
            rest_probability=0.1,
            patience_s=_tri(900, 1800, 3600),
            source="default",
            interests={"굿즈": 2.0, "체험": 1.4, "먹거리": 0.8},
            session_interest={"performance": 1.1, "ceremony": 1.0, "draw": 1.3},
            arrive_for_sessions=0.1,
            arrive_at_gate=0.5,
            group_size={"1": 0.4, "2": 0.5, "3": 0.1},
            after_session_min=_tri(0, 5, 20),
        ),
        Profile(
            id="companion",
            label="동반 관객",
            share=0.05,
            speed_mps=_speed(0.95, 0.15, 0.5, 1.3),
            visit_probability={},
            revisit_probability=0.05,
            rest_probability=0.6,
            patience_s=_tri(240, 600, 1200),
            source="default",
            interests={"먹거리": 1.3, "체험": 1.0, "굿즈": 0.8},
            session_interest={"performance": 1.0, "ceremony": 0.8},
            arrive_for_sessions=0.7,
            group_size={"2": 0.3, "3": 0.4, "4": 0.3},
            after_session_min=_tri(3, 8, 20),
        ),
    ]


def festival_profiles() -> list[Profile]:
    """대학 축제 참가자 유형 템플릿.

    - 재학생: 무리 지어 오래 머물며 먹거리·체험 부스를 돌고 공연을 봅니다.
    - 외부 관람객: 저녁 메인 공연(헤드라이너)을 보러 그 시각에 맞춰 옵니다.
    - 지역 주민·가족: 낮에 와서 체험·먹거리 위주로 짧게 머뭅니다.
    """
    return [
        Profile(
            id="student",
            label="재학생",
            share=0.6,
            speed_mps=_speed(1.25, 0.2, 0.7, 1.8),
            visit_probability={},
            revisit_probability=0.2,
            rest_probability=0.3,
            patience_s=_tri(300, 900, 1800),
            source="default",
            stay_min=_tri(90, 180, 300),
            interests={"먹거리": 1.5, "체험": 1.3, "굿즈": 1.0, "업계": 0.5},
            session_interest={"performance": 1.2, "draw": 1.3, "ceremony": 0.8, "keynote": 0.3},
            arrive_for_sessions=0.3,
            group_size={"2": 0.35, "3": 0.35, "4": 0.3},
        ),
        Profile(
            id="visitor",
            label="외부 관람객",
            share=0.3,
            speed_mps=_speed(1.2, 0.2, 0.6, 1.8),
            visit_probability={},
            revisit_probability=0.05,
            rest_probability=0.2,
            patience_s=_tri(300, 900, 1800),
            source="default",
            stay_min=_tri(60, 120, 200),
            interests={"먹거리": 1.3, "체험": 0.8, "굿즈": 1.0},
            session_interest={"performance": 1.6, "draw": 0.8, "keynote": 0.2},
            arrive_for_sessions=0.6,
            group_size={"1": 0.15, "2": 0.55, "3": 0.3},
            after_session_min=_tri(0, 5, 15),
        ),
        Profile(
            id="local",
            label="지역 주민·가족",
            share=0.1,
            speed_mps=_speed(1.0, 0.15, 0.6, 1.4),
            visit_probability={},
            revisit_probability=0.1,
            rest_probability=0.5,
            patience_s=_tri(240, 600, 1200),
            source="default",
            stay_min=_tri(45, 90, 150),
            interests={"체험": 1.5, "먹거리": 1.4, "업계": 0.5},
            session_interest={"performance": 1.0, "draw": 1.2},
            arrive_for_sessions=0.3,
            group_size={"3": 0.4, "4": 0.45, "5": 0.15},
        ),
    ]


# 시작·종료 시각(분)과 무대 id로 기본 일정(세션, 점심·휴식)을 만듭니다.
StarterTimeline = Callable[[int, int, str], tuple[list[Program], list[BreakWindow]]]


@dataclass(frozen=True)
class EventTemplate:
    id: str
    label: str
    summary: str
    profiles: Callable[[], list[Profile]]
    # 게이트가 공식 시작 몇 분 전에 열리는지와 10분 구간별 도착 비율(게이트부터)
    gate_lead_min: int = 30
    arrival_weights: tuple[float, ...] = (0.15, 0.25, 0.25, 0.2, 0.1, 0.05)
    group_size: dict[str, float] = field(default_factory=lambda: {"1": 0.4, "2": 0.4, "3": 0.1, "4": 0.1})
    # 퇴장 구간(종료 시각 기준 분, 비율). None이면 마지막 1시간에 30%·70%로 나갑니다.
    departure_spans: tuple[tuple[int, int, float], ...] | None = None
    # 시작 시각의 뜻(화면 안내용)
    start_means: str = "행사 시작"
    starter: StarterTimeline | None = None


def _hhmm(minutes: int) -> str:
    bounded = max(0, min(24 * 60 - 1, minutes))
    return f"{bounded // 60:02d}:{bounded % 60:02d}"


def _program(stage: str, start: int, end: int, title: str, kind: str, attendance: float, **extra) -> Program:
    return Program(
        object_id=stage,
        start=_hhmm(start),
        end=_hhmm(end),
        title=title,
        kind=kind,
        attendance=attendance,
        source="default",
        **extra,
    )


def _lunch(start: int, end: int, share: float) -> list[BreakWindow]:
    """행사가 12–13시를 모두 덮으면 점심 시간을 넣습니다."""
    noon, one = 12 * 60, 13 * 60
    return (
        [BreakWindow(label="점심", start="12:00", end="13:00", share=share, source="default")]
        if start <= noon and end >= one
        else []
    )


def _expo_starter(start: int, end: int, stage: str) -> tuple[list[Program], list[BreakWindow]]:
    lunch = _lunch(start, end, 0.4)
    programs = [_program(stage, start, start + 20, "개막식", "ceremony", 0.3, after_food=0.1)]
    # 발표는 점심이 있으면 점심 뒤(13:30), 없으면 시작 2시간 뒤에 열고, 추첨(끝나기 1시간 전)과 겹치지 않게 합니다.
    talk = 13 * 60 + 30 if lunch else start + 120
    if end - start >= 240 and talk + 40 <= end - 60:
        programs.append(_program(stage, talk, talk + 40, "업계 발표", "keynote", 0.25, after_food=0.2))
    if end - start >= 120:
        programs.append(_program(stage, end - 60, end - 40, "경품 추첨", "draw", 0.3))
    return programs, lunch


def _conference_starter(start: int, end: int, stage: str) -> tuple[list[Program], list[BreakWindow]]:
    """개막 기조 뒤 50분 발표와 10분 쉬는 시간을 반복하고, 점심 시간은 건너뜁니다."""
    lunch = _lunch(start, end, 0.8)
    programs = [
        _program(stage, start, start + min(50, end - start), "개막 기조연설", "keynote", 0.9, after_food=0.3)
    ]
    t = start + 60
    number = 1
    while t + 50 <= end:
        if lunch and t < 13 * 60 and t + 50 > 12 * 60:
            t = 13 * 60
            continue
        programs.append(_program(stage, t, t + 50, f"발표 세션 {number}", "keynote", 0.75, after_food=0.3))
        number += 1
        t += 60
    return programs, lunch


def _concert_starter(start: int, end: int, stage: str) -> tuple[list[Program], list[BreakWindow]]:
    # 공연 행사의 시작·종료 시각은 공연 시작·종료입니다. 관객은 30분 전부터 자리로 갑니다.
    return [
        _program(
            stage,
            start,
            end,
            "본 공연",
            "performance",
            0.95,
            gather_min=30,
            overflow="stand",
            after_food=0.05,
        )
    ], []


def _festival_starter(start: int, end: int, stage: str) -> tuple[list[Program], list[BreakWindow]]:
    """오후에 짧은 공연을 90분마다 열고, 마지막 1시간은 헤드라이너 공연입니다."""
    programs = []
    t = start + 60
    number = 1
    # 짧은 공연은 메인 공연 집결(끝나기 90분 전)과 겹치지 않게 끝냅니다.
    while t + 40 <= end - 100:
        programs.append(
            _program(stage, t, t + 40, f"동아리 공연 {number}", "performance", 0.25, after_food=0.3)
        )
        number += 1
        t += 90
    headliner = max(start, end - 60)
    programs.append(
        _program(stage, headliner, end, "메인 공연", "performance", 0.7, gather_min=30, after_food=0.1)
    )
    dinner = (
        [BreakWindow(label="저녁", start="18:00", end="19:00", share=0.4, source="default")]
        if start <= 18 * 60 and end >= 19 * 60
        else []
    )
    return programs, dinner


def _networking_starter(start: int, end: int, stage: str) -> tuple[list[Program], list[BreakWindow]]:
    return [_program(stage, start + 10, start + 25, "개회 인사", "ceremony", 0.6, after_food=0.4)], []


def _party_starter(start: int, end: int, stage: str) -> tuple[list[Program], list[BreakWindow]]:
    middle = (start + end) // 2
    return [
        _program(stage, middle - 15, middle + 15, "메인 프로그램", "performance", 0.5, after_food=0.3)
    ], []


def _game_starter(start: int, end: int, stage: str) -> tuple[list[Program], list[BreakWindow]]:
    final = max(start, end - 50)
    return [_program(stage, final, final + 30, "결승·시상", "ceremony", 0.5, after_food=0.2)], []


TEMPLATES: dict[str, EventTemplate] = {
    t.id: t
    for t in (
        EventTemplate(
            id="festival",
            label="대학 축제",
            summary="재학생·외부 관람객·지역 주민이 부스를 돌고, 저녁 메인 공연에 몰립니다.",
            profiles=festival_profiles,
            group_size={"1": 0.15, "2": 0.4, "3": 0.25, "4": 0.2},
            starter=_festival_starter,
        ),
        EventTemplate(
            id="expo",
            label="박람회·전시",
            summary="바이어·일반 관람객·가족이 부스를 보며 머물고, 개막식·발표·추첨에 모입니다.",
            profiles=expo_profiles,
            starter=_expo_starter,
        ),
        EventTemplate(
            id="seminar",
            label="컨퍼런스·세미나",
            summary="세션 시각에 맞춰 와서 앉아 듣고, 쉬는 시간과 점심에 먹거리·휴게로 한꺼번에 이동합니다.",
            profiles=conference_profiles,
            gate_lead_min=50,
            arrival_weights=(0.05, 0.1, 0.2, 0.3, 0.2, 0.1, 0.05),
            group_size={"1": 0.7, "2": 0.25, "3": 0.05},
            start_means="첫 세션 시작",
            starter=_conference_starter,
        ),
        EventTemplate(
            id="concert",
            label="공연·콘서트",
            summary="게이트가 공연 90분 전에 열려 굿즈 줄이 생기고, 공연 직전 입장이 몰리며, 끝나면 한꺼번에 나갑니다.",
            profiles=concert_profiles,
            gate_lead_min=90,
            arrival_weights=(0.04, 0.05, 0.06, 0.08, 0.1, 0.15, 0.22, 0.22, 0.08),
            group_size={"1": 0.2, "2": 0.6, "3": 0.1, "4": 0.1},
            departure_spans=((-15, 0, 0.1), (0, 10, 0.9)),
            start_means="공연 시작",
            starter=_concert_starter,
        ),
        EventTemplate(
            id="networking",
            label="네트워킹",
            summary="참가자 유형 템플릿은 아직 없습니다(단일 유형).",
            profiles=generic_profiles,
            starter=_networking_starter,
        ),
        EventTemplate(
            id="party",
            label="파티",
            summary="참가자 유형 템플릿은 아직 없습니다(단일 유형).",
            profiles=generic_profiles,
            starter=_party_starter,
        ),
        EventTemplate(
            id="game",
            label="게임 행사",
            summary="참가자 유형 템플릿은 아직 없습니다(단일 유형).",
            profiles=generic_profiles,
            starter=_game_starter,
        ),
    )
}
DEFAULT_TEMPLATE = EventTemplate(
    id="other", label="기타", summary="참가자 유형 템플릿이 없습니다(단일 유형).", profiles=generic_profiles
)


def event_template(event_type: str | None) -> EventTemplate:
    return TEMPLATES.get(event_type or "", DEFAULT_TEMPLATE)


def starter_timeline(
    event_type: str, starts_at: str, ends_at: str, stage_id: str
) -> tuple[list[Program], list[BreakWindow]]:
    """행사 종류별 기본 일정. 호스트가 그대로 쓰거나 고쳐 쓰는 출발점입니다."""
    template = event_template(event_type)
    if template.starter is None:
        return [], []
    start, end = clock_to_s(starts_at) // 60, clock_to_s(ends_at) // 60
    if end <= start:
        return [], []
    return template.starter(start, end, stage_id)
