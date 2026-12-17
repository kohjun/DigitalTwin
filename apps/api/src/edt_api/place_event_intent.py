"""Read a partial event brief from chat without changing any layout or inferring missing minima."""

import re
from collections.abc import Mapping
from decimal import Decimal

from .place_event_models import EventBrief

_PURPOSE = {
    "lecture": r"북\s*토크|북\s*콘서트|강연(?!장)|강의(?!실)|특강|발표|세미나(?!실)|설명회|토크쇼|컨퍼런스|강좌|포럼|"
               r"\b(?:book talk|talk|lecture|seminar|presentation|conference)\b",
    "workshop": r"워크\s*[숍샵]|수업|실습|체험|클래스|분임|조별|그룹\s*활동|\b(?:workshop|class|training)\b",
    "banquet": r"연회(?!장)|웨딩(?!홀)|결혼식|피로연|돌잔치|회식|만찬|식사|디너|파티(?!\s*룸)|"
               r"\b(?:banquet|wedding|dinner|party(?! room))\b",
    "meeting": r"회의(?!실)|미팅|토론|간담회|이사회|면접|회담|\b(?:meeting(?! room)|discussion|boardroom)\b",
    "networking": r"네트워킹|교류회|스탠딩|입식|리셉션|칵테일|친목|\b(?:networking|reception|standing)\b",
    "general": r"일반\s*행사|general event",
}
_PEOPLE = (r"(?:명(?!칭)|인(?!칭|치|원|분|용?\s*(?:탁자|테이블|소파|의자))|사람|"
           r"people\b|persons?\b|participants?\b|attendees?\b|guests?\b|pax\b)")
_SEATS = r"(?:좌?석|seats?\b)"
_NUMBER = r"(?<![\d.])([+-]?(?:\d+(?:\.\d+)?|\.\d+))"
_SEPARATOR = r"\s*(?:수\s*)?(?:는|은|을|를|이|가|만|도|:|：|=|of|is|to|for)?\s*(?:최소|총|약|at least)?\s*"
_ATTENDEES = re.compile(rf"{_NUMBER}\s*{_PEOPLE}")
_SEAT_COUNT = re.compile(rf"{_NUMBER}\s*{_SEATS}")
_CHAIR_COUNT = re.compile(rf"의자{_SEPARATOR}{_NUMBER}\s*개")
_ATTENDEE_LABEL = re.compile(rf"(?:인원|참석자|참가자|정원|attendees?|guests?){_SEPARATOR}{_NUMBER}(?![\d.]|\s*{_SEATS})")
_SEAT_LABEL = re.compile(rf"(?:좌석|앉을\s*자리|seats?|seating){_SEPARATOR}{_NUMBER}(?![\d.]|\s*{_PEOPLE})")
_ROUTE = r"통로|동선|보행로|진입로|복도|aisles?|walkways?|corridor|passage"
_TARGETS = {"stage": r"무대|단상|stage", "counter": r"카운터|계산대|counter", "front": r"앞쪽|전면|front"}
_DISTANCE = re.compile(rf"{_NUMBER}\s*(밀리미터|센티미터|센티|미터|mm|cm|met(?:er|re)s?|m)(?![a-z])")
_UNIT = {"mm": 1000, "밀리미터": 1000, "cm": 100, "센티미터": 100, "센티": 100}
_PIN = r"그대로|고정|유지|옮기지\s*(?:말|마)|움직이지\s*(?:말|마)|\b(?:keep|freeze|fix|lock|preserve)\b"
_SELECTED = r"이것|이거|그것|그거|선택(?:한|된|한\s*가구)?|이\s*가구|this|selected"
_MONEY = re.compile(r"(?<![\d.])([+-]?\d[\d,]*(?:\.\d+)?)\s*(만|천)?\s*(?:원|krw\b)")
_KOREAN_DIGITS = {"한": 1, "두": 2, "세": 3, "네": 4, "다섯": 5, "여섯": 6, "일곱": 7, "여덟": 8, "아홉": 9}
_KOREAN_TENS = {"열": 10, "스무": 20, "스물": 20, "서른": 30, "마흔": 40, "쉰": 50}
_SPOKEN = re.compile(r"(?<![가-힣])(?:(열|스무|스물|서른|마흔|쉰)\s*)?"
                     r"(한|두|세|네|다섯|여섯|일곱|여덟|아홉)?(?=\s*(?:명|좌?석))")


def _spoken_number(match):
    return str(_KOREAN_TENS.get(match[1], 0) + _KOREAN_DIGITS.get(match[2], 0)) if match[0] else ""


def _count(text, patterns, label, minimum):
    values = {Decimal(m[1]) for pattern in patterns for m in pattern.finditer(text)}
    if len(values) > 1:
        raise ValueError(f"{label} 조건이 여러 개예요. 기준이 될 숫자 하나를 지정해 주세요.")
    if not values:
        return None
    value = values.pop()
    if not minimum <= value <= 1000 or value != int(value):
        raise ValueError(f"{label} 조건은 {minimum}에서 1000 사이의 정수로 알려 주세요.")
    return int(value)


def _budget(text):
    matches = list(_MONEY.finditer(text))
    if not matches:
        return None
    match = matches[0]
    if "," in match[1] and not re.fullmatch(r"\d{1,3}(,\d{3})+", match[1]):
        raise ValueError("예산의 쉼표 위치를 확인해 주세요.")
    amount = Decimal(match[1].replace(",", "")) * {"만": 10000, "천": 1000, None: 1}[match[2]]
    if len(matches) > 1 or not 0 <= amount <= 10**12 or amount != int(amount):
        raise ValueError("총예산을 0원에서 1조 원 사이로 한 번만 알려 주세요.")
    return int(amount)


def _route(text):
    targets = [name for name, pattern in _TARGETS.items()
               if re.search(rf"(?:{pattern})\s*(?:앞)?\s*(?:까지|로|쪽)|(?:to|toward)\s+(?:the\s+)?(?:{pattern})", text)]
    if len(targets) > 1:
        raise ValueError("비교할 통로의 목적지를 하나만 지정해 주세요.")
    target = targets[0] if targets else None
    if not target and not re.search(_ROUTE, text):
        return None, None
    widths = {float(m[1]) / _UNIT.get(m[2], 1) for m in _DISTANCE.finditer(text)}
    if len(widths) > 1:
        raise ValueError("기준으로 삼을 통로 폭 하나를 알려 주세요.")
    width = next(iter(widths), None)
    if width is not None and not .4 <= width <= 20:
        raise ValueError("통로 폭은 0.4m에서 20m 사이로 알려 주세요.")
    if width is None and re.search(rf"(?:{_ROUTE})\s*(?:넓이|너비|폭|width)?{_SEPARATOR}{_NUMBER}(?![\d.]|\s*(?:명|석|개))", text):
        raise ValueError("통로 폭을 ‘1.2m’ 또는 ‘120cm’처럼 단위와 함께 알려 주세요.")
    return target, width


def _pins(text, selected, kinds):
    pinned = []
    keep = []
    for phrase in re.split(r"[,.;]|하고\s+|두고\s+|(?:\s+and\s+)(?=keep|lock)", text):
        if not re.search(_PIN, phrase):
            continue
        if re.search(_SELECTED, phrase) or re.search(r"이\s*(?:의자|탁자|테이블|소파|화분)", phrase):
            if not selected:
                raise ValueError("고정할 가구를 먼저 화면에서 선택해 주세요.")
            pinned = [selected]
            continue
        for kind, pattern in {**kinds, "counter": "카운터|계산대|counter", "stage": "무대|단상|stage"}.items():
            if kind not in keep and re.search(pattern, phrase):
                keep.append(kind)
    return pinned, keep


def _room(text):
    if re.search(r"(?:저쪽|이쪽|저|이|그|다른|옆)\s*방(?:에서|에|은|을|\s|$)", text):
        return "?"
    match = re.search(r"(?:^|\s)([a-z0-9가-힣_-]{1,25}\s*(?:방|실|룸|홀))에(?:서)?(?:\s|$)", text, re.IGNORECASE)
    if match:
        return match[1]
    return None


def parse_brief(text: str, selected: str | None, kinds: Mapping[str, str]) -> EventBrief | None:
    """The caller removes room dimensions first, so a room depth cannot become an aisle width."""
    command = _SPOKEN.sub(_spoken_number, text.lower())
    command = re.sub(r"(네트워킹|스탠딩|칵테일)\s*파티(?!\s*룸)", r"\1", command)
    command = re.sub(r"\b(networking|standing|cocktail)\s+party\b", r"\1", command)
    command = re.sub(r"(?<=\d),(?=\d{3}(?!\d))", "", command)
    attendees = _count(command, (_ATTENDEES, _ATTENDEE_LABEL), "인원", 1)
    seats = _count(command, (_SEAT_COUNT, _SEAT_LABEL), "좌석 수", 0)
    target, width = _route(command)
    budget = _budget(command)
    fixed, keep = _pins(command, selected, kinds)
    window = bool(re.search(r"창가|창문|window", command))
    purposes = [name for name, pattern in _PURPOSE.items() if re.search(pattern, command)]
    if not (attendees is not None or seats is not None or width is not None or budget is not None
            or fixed or keep or purposes or (window and re.search(r"선호|prefer", command))):
        return None
    if not purposes and re.search(r"강연장|강의실|세미나실", command):
        purposes.append("lecture")
    if not purposes and re.search(r"회의실|meeting room", command):
        purposes.append("meeting")
    if not purposes and "입석" in command:
        purposes.append("networking")
    if len(purposes) > 1:
        raise ValueError("행사 목적이 여러 개예요. 먼저 비교할 목적 하나를 골라 주세요.")
    if re.search(r"\d\s*(?:[-~–]|에서|부터)\s*\d+(?:\.\d+)?\s*(?:명|인|석|m|미터|cm)", command):
        raise ValueError("비교에 사용할 인원, 좌석 수와 통로 폭은 범위 대신 각각 한 값으로 알려 주세요.")
    if _CHAIR_COUNT.search(command) and not re.search(r"추가|빼|삭제|제거", command):
        seats = _count(command, (_SEAT_COUNT, _SEAT_LABEL, _CHAIR_COUNT), "좌석 수", 0)
    if re.search(r"(?:좌석|의자)\s*(?:없이|없는)|입석\s*(?:만|전용)|전원\s*입석|standing only|no seats", command):
        if seats:
            raise ValueError("좌석 없는 배치와 좌석 수를 동시에 요청했어요. 필요한 좌석 수를 확인해 주세요.")
        seats = 0
    return EventBrief(purpose=purposes[0] if purposes else None, attendees=attendees, seats=seats,
                      aisle_m=width, route_to=target, fixed_ids=fixed, keep_kinds=keep,
                      budget_krw=budget, prefer_window=window, room_id=_room(text))
