"""Text to validated draft commands. No lookups, uploads or layout mutations here."""

import math
import re
from typing import Literal

from edt_agent.models.anthropic_model import ClaudeModel, credentials_available
from edt_agent.models.base import ModelError, ToolSpec, user_entry
from edt_domain.schema import BrightnessPercent, ColorTemperature, FurnitureDesign, RoomFinishes
from pydantic import BaseModel, ConfigDict, Field

from .place_actions import InteriorStyle, Kind
from .place_drafts import Category
from .place_event_intent import parse_brief
from .place_event_models import EventBrief
from .place_links import _PAIR, _URL
from .settings import load_settings

Style = Literal["open", "social", "rows"]


class Intent(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)

    op: Literal["search", "generate", "walk", "top", "render", "compare", "select", "plan",
                "undo", "reset", "help", "add", "move", "rotate", "remove", "arrange", "alternative",
                "style", "lighting"]
    space_id: str | None = Field(default=None, min_length=1, max_length=200)
    interior_style: InteriorStyle | None = None
    brightness_pct: BrightnessPercent | None = None
    temperature_k: ColorTemperature | None = None
    # Intent consumers project the complete DraftAction field set. The picker
    # supplies these overrides directly, so plain chat leaves both unset.
    finishes: RoomFinishes | None = None
    furniture: dict[str, FurnitureDesign] | None = Field(default=None, max_length=256)
    query: str = Field(default="", max_length=4096)
    name: str = Field(default="", max_length=200)
    width_m: float | None = Field(default=None, ge=4, le=80)
    depth_m: float | None = Field(default=None, ge=4, le=80)
    category: Category | None = None
    option: int | None = Field(default=None, ge=1)
    kind: Kind | None = None
    object_id: str | None = Field(default=None, min_length=1, max_length=100)
    count: int = Field(default=1, ge=1, le=24)
    dx_m: float = Field(default=0, ge=-80, le=80)
    dy_m: float = Field(default=0, ge=-80, le=80)
    rotation_deg: float = Field(default=90, ge=-360, le=360)
    style: Style = "open"
    message: str = ""
    then: Literal["add", "arrange", "compare", "walk", "plan"] | None = None
    brief: EventBrief | None = None
    via_model: bool = False


# Keep the model's capabilities narrow. Never pass a file, URL, object ID or session history.
class _Suggestion(BaseModel):
    model_config = Intent.model_config
    op: Literal["walk", "top", "render", "compare", "arrange", "alternative", "add", "help"]
    style: Style = "open"
    kind: Kind | None = None
    count: int = Field(default=1, ge=1, le=24)


def _suggest(text: str) -> Intent | None:
    if not credentials_available():
        return None
    try:
        settings = load_settings()
        model = ClaudeModel(name=settings.agent_model, effort=settings.agent_effort)
        tool = ToolSpec("interpret_command", "3D 편집 요청 한 가지를 분류합니다.", _Suggestion.model_json_schema())
        turn = model.complete(
            "공간 편집 명령만 해석하세요. 명시적 추가만 add, 동선 확보는 open, 대화 중심은 social, "
            "강의식은 rows입니다. 모호하거나 지원하지 않는 요청은 help로 처리하세요.",
            [tool], [user_entry(text)],
        )
        if turn.stop != "tool_use" or len(turn.tool_calls) != 1 or turn.tool_calls[0].name != tool.name:
            return None
        action = _Suggestion.model_validate(turn.tool_calls[0].input)
        if action.op == "help" or (action.op == "add" and not action.kind):
            return None
        return Intent(**action.model_dump(), via_model=True)
    except (ModelError, ValueError, OSError):
        return None


_ROOMS: list[tuple[str, Category, str]] = [
    (r"스터디\s*카페|독서실|열람실|도서관|서재|study room|library", "reading", "열람실"),
    (r"카페|커피숍|커피샵|café|cafe|coffee shop", "cafe", "카페"),
    (r"식당|음식점|레스토랑|restaurant", "restaurant", "음식점"),
    (r"파티\s*룸|라운지|party room|lounge", "party", "파티룸"),
    (r"연회장|강당|강의실|행사장|웨딩홀|hall", "hall", "연회장"),
    (r"야외|테라스|정원|outdoor|terrace", "outdoor", "야외 공간"),
    (r"거실|living room", "studio", "거실"),
    (r"스튜디오|작업실|사무실|침실|원룸|방(?!향)|studio|office|bedroom", "studio", "스튜디오"),
]
_KINDS: dict[Kind, str] = {
    "chair": r"의자|체어|\bchairs?\b",
    "table": r"테이블|탁자|식탁|책상|원탁|\b(?:table|desk)s?\b",
    "sofa": r"소파|쇼파|\b(?:sofas?|couch(?:es)?)\b",
    "plant": r"화분|식물|\bplants?\b",
    "bench": r"벤치|\bbench(?:es)?\b",
    "bed": r"침대|\bbeds?\b",
    "bookcase": r"책장|선반|\b(?:bookcases?|bookshel(?:f|ves))\b",
    "tv": r"티비|텔레비전|텔레비젼|(?<![a-z])tvs?(?![a-z])",
}
_NUMBERS = {
    "한": 1, "두": 2, "세": 3, "네": 4, "다섯": 5, "여섯": 6, "일곱": 7, "여덟": 8, "아홉": 9, "열": 10,
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
}
_ENGLISH_COUNT = re.compile(
    r"\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?=" + "|".join(_KINDS.values()) + ")"
)
_CAPACITY = re.compile(r"(?<!\d)(\d+)\s*(?:인|명|석)(?!칭)")
_NUM = r"(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)"
_SIZE = re.compile(rf"(?<![\d.])(-?{_NUM})\s*(?:m|미터)?\s*(?:[×x*✕]|[, ]*세로)\s*(-?{_NUM})\s*(?:m|미터)?")
_DISTANCE = re.compile(rf"({_NUM})\s*(mm|cm|밀리미터|센티미터|센티|미터|m)")
_CREATE = r"만들|생성|그려|모델링|구현|복원|시각화|꾸며|설계|create|generate|build"
_FIND = r"검색|찾아|불러|열어|search|find"
_COMPARE = r"비교|여러\s*(?:가지|배치|안)|(?:\d+|두|세)\s*가지\s*배치|compare"
_WALK = r"둘러|걸어|산책|1인칭|일인칭|투어|워크스루|walk|tour"
_ADD = r"추가|배치|놓아|놔|넣어|설치|두고|두자|둬|\b(?:add|put|place)\b"


def _count(text: str) -> int:
    match = re.search(
        r"([+-]?\d+(?:\.\d+)?|(?:열|스물|서른)?\s*(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉)|열|스무|서른)"
        r"\s*(?:개|대|점|장|그루|좌석)", text,
    )
    if not match:
        match = _ENGLISH_COUNT.search(text)
    if not match:
        return 1
    value = match[1].replace(" ", "")
    if value.isdigit():
        return int(value)
    if value == "스무":
        return 20
    for prefix, base in (("열", 10), ("스물", 20), ("서른", 30)):
        if value.startswith(prefix):
            return base + _NUMBERS.get(value[len(prefix):], 0)
    return _NUMBERS.get(value, 0)


def _movement(text: str) -> tuple[float, float] | None:
    match = _DISTANCE.search(text)
    distance = .5
    if match:
        unit = match[2]
        divisor = 1000 if unit in ("mm", "밀리미터") else 100 if unit.startswith(("cm", "센티")) else 1
        distance = float(match[1]) / divisor
    if not 0 < distance <= 80 or len(_DISTANCE.findall(text)) > 1:
        return None
    directions = [
        (r"오른|우측|동쪽|\bright\b", distance, 0),
        (r"왼|좌측|서쪽|\bleft\b", -distance, 0),
        (r"위쪽|위로|북쪽|앞으로|앞쪽|\b(?:up|forward)\b", 0, distance),
        (r"아래|밑으로|남쪽|뒤로|뒤쪽|\b(?:down|back)\b", 0, -distance),
    ]
    matches = [(x, y) for pattern, x, y in directions if re.search(pattern, text)]
    return matches[0] if len(matches) == 1 else None


def _action(text: str, selected: str | None) -> Intent | None:
    if re.search(r"도움|할 수 있|사용법|help", text):
        return Intent(op="help")
    if re.search(r"초기화|처음(?:으로|부터|\s*배치)|원래\s*배치|리셋|reset", text):
        return Intent(op="reset")
    if re.search(r"^(?:실행\s*)?취소|되돌|되감|한\s*단계\s*전|이전\s*배치|undo", text):
        return Intent(op="undo")
    if re.search(_COMPARE, text):
        return Intent(op="compare")
    if re.search(r"(?:둘러보기|투어|walk).*(?:종료|끝|나가|stop)|(?:3d|입체)\s*(?:보기|뷰|화면)", text):
        return Intent(op="render")
    if re.search(_WALK, text):
        return Intent(op="walk")
    if re.search(r"평면|위에서|탑\s*뷰|조감도|2d|\btop\b|floor plan", text):
        return Intent(op="top")
    if re.search(r"렌더|render|^3d$|^3d로\s*(?:봐|보|돌아|돌려)|입체로", text):
        return Intent(op="render")
    style: Style = "open"
    if re.search(r"대화|모임|마주|모아|소셜|social", text):
        style = "social"
    elif re.search(r"강의|열로|일렬|줄로|줄지|정렬|rows?", text):
        style = "rows"
    if re.search(r"(?:다른|새로운|새|다음)\s*(?:배치|대안|안)|alternative|another layout", text):
        return Intent(op="alternative", style=style)
    kinds = [k for k, pattern in _KINDS.items() if re.search(pattern, text)]
    if len(kinds) > 1:
        return Intent(op="help", message="가구 종류를 한 번에 하나씩 알려 주세요.")
    kind = kinds[0] if kinds else None
    count = _count(text)
    if not 1 <= count <= 24:
        return Intent(op="help", message="가구 수는 1개에서 24개 사이로 알려 주세요.")
    if re.search(r"선택(?:한|된)|선택\s*중|selected", text) and (not selected or count != 1):
        return Intent(op="help", message="수정할 가구 한 개를 먼저 선택해 주세요.")
    target = {"kind": kind, "object_id": selected if count == 1 else None, "count": count}
    if re.search(r"삭제|제거|없애|치워|빼\s*줘|지워|remove|delete", text):
        if re.search(r"모두|전부|싹|한꺼번에|\ball\b", text):
            return Intent(op="help", message="삭제할 가구 종류와 개수를 알려 주세요.")
        return Intent(op="remove", **target)
    if re.search(r"회전|돌려|돌리|rotate|turn", text):
        angle = re.search(rf"([+-]?{_NUM})\s*(?:도|°|deg)", text)
        degrees = float(angle[1]) if angle else 90
        if abs(degrees) > 360:
            return Intent(op="help", message="회전 각도는 -360도에서 360도 사이로 알려 주세요.")
        if re.search(r"시계\s*방향|오른|clockwise", text) and not re.search(r"반\s*시계|counter[- ]?clockwise", text):
            degrees = -abs(degrees)
        return Intent(op="rotate", rotation_deg=degrees, **target)
    movement = _movement(text)
    if re.search(r"옮|이동|움직|밀어|당겨|move|shift", text) or (movement and not re.search(_ADD, text)):
        if not movement:
            return Intent(op="help", message="이동할 방향과 거리를 ‘오른쪽으로 50cm’처럼 알려 주세요.")
        return Intent(op="move", dx_m=movement[0], dy_m=movement[1], **target)
    if kind and re.search(_ADD, text) and not re.search(r"재배치|다시\s*배치", text):
        note = ""
        if re.search(r"창가|창문|벽면|구석|가운데|중앙|입구|왼쪽|오른쪽|window", text):
            note = "요청한 위치를 확정할 수 없어 빈자리에 배치합니다. 선택 후 방향과 거리로 조정해 주세요."
        return Intent(op="add", kind=kind, count=count, message=note)
    if style != "open" or re.search(r"재배치|배치해|배치\s*바꿔|동선|통로|넓게|여유|arrange|open layout", text):
        return Intent(op="arrange", style=style)
    return None


def _start(draft: Intent, action: Intent | None) -> Intent:
    if not action or action.op not in ("add", "arrange", "compare", "walk"):
        return draft
    return draft.model_copy(update={"then": action.op, "kind": action.kind, "count": action.count,
                                    "style": action.style, "message": action.message})


def _option(text: str) -> int | None:
    match = re.search(r"(첫|두|세|네|다섯|\d{1,3})\s*(?:번\s*째|번(?!길|가|지)|안)|([abc])\s*안"
                      r"|\b(?:option|layout)\s*(\d{1,3})\b|^(\d{1,3})$", text)
    if not match:
        return None
    value = next(v for v in match.groups() if v)
    return int(value) if value.isdigit() else {"첫": 1, "a": 1, "b": 2, "c": 3, **_NUMBERS}[value]


def _generate(command: str, size: re.Match | None, room: tuple[str, Category, str] | None,
              action: Intent | None) -> Intent:
    if action and action.op == "help" and action.message:
        return action
    _, category, name = room or ("", "studio", "새 공간")
    width, depth = 10.0, 8.0
    if size:
        width, depth = float(size[1]), float(size[2])
        if not (4 <= width <= 80 and 4 <= depth <= 80):
            return Intent(op="help", message="가로와 세로를 각각 4m에서 80m 사이로 알려 주세요.")
    elif category == "cafe" and (capacity := _CAPACITY.search(command)):
        # At 8m wide the café has four seats per 3.3m row, a 2m counter and 1.3m entry clearance.
        seats = int(capacity[1])
        if not 1 <= seats <= 48:
            return Intent(op="help", message="기본 카페는 1~48인으로 만들 수 있어요. 가로와 세로를 지정해도 돼요.")
        width, depth = 8.0, math.ceil(3.3 * (1 + (seats + 3) // 4))
    return _start(Intent(op="generate", name=name, category=category, width_m=width, depth_m=depth), action)


def _event_venue(text: str) -> str:
    # Split the venue from the event instructions. Never submit the whole event brief to search.
    named = re.match(r"(.{1,100}?점)(?:에서|에|을|를|\s|,)", text)
    if named and named[1] != "음식점":
        return named[1]
    split = re.match(r"(.{1,100}?)(?:에서|(?:을|를)?\s*(?:검색|찾아|불러))", text)
    if not split:
        return ""
    location = split[1].strip()
    if re.fullmatch(r"(?!이 |그 |이곳 |현재 |저 |새 |우리 )\S+(?:\s+\S+)*\s+(?:파티룸|연회장|웨딩홀)", location):
        return location
    if re.search(r"안$|번째|번$|입구|출입|목적|참석|배치|통로|공간|여기|거기|행사|방$|룸$|실$|홀$|"
                 r"\d\s*(?:명|인|석|cm|m)|^이\s|^지금|^현재|^이곳|^이카페|^매장$|^강연장$|"
                 r"^강연$|^회의$|^강의$|^북\s*토크$|^워크[숍샵]$|^네트워킹$", location):
        return ""
    if any(re.fullmatch(pattern, location) for pattern, _, _ in _ROOMS):
        return ""
    return location


def _plan(text: str, active: bool, selected: str | None, *, query: str = "") -> Intent | None:
    command = text.lower()
    size = _SIZE.search(command)
    # Preserve the existing capacity template and one-step row arrangement shortcut.
    if re.fullmatch(r"(?:\d+\s*(?:인용?|명|석)\s*카페|카페\s*\d+\s*(?:인용?|명|석))\s*"
                    r"(?:만들어|생성해)?\s*(?:줘|주세요)?", command):
        return None
    if re.fullmatch(r"강의식(?:으로)?\s*(?:다시\s*)?(?:재?배치(?:해\s*줘)?)?", command):
        return None
    try:
        brief = parse_brief(_SIZE.sub(" ", text), selected, _KINDS)
    except ValueError as error:
        return Intent(op="help", message=str(error))
    if not brief:
        return None
    if re.search(r"하지\s*마|넣지\s*마|배치하지\s*말|don't|do not", command):
        return Intent(op="help", message="원하는 행사 조건을 인원, 최소 좌석 수와 통로 폭으로 알려 주세요.")
    if not query and not size:
        query = _event_venue(text)
    if query:
        if brief.room_id and query.endswith(brief.room_id):
            brief = brief.model_copy(update={"room_id": None})
        return Intent(op="search", query=query, then="plan", brief=brief)
    if active and not size and not re.search(r"새\s*(?:공간|장소|방|카페)", command):
        option = _option(command) if re.search(r"번(?!\s*방)|옵션|안에서|[abc]안|option|layout", command) else None
        if option == 0:
            return Intent(op="help", message="배치안 번호는 1부터 시작합니다.")
        return Intent(op="plan", brief=brief, option=option)
    room = next((item for item in _ROOMS if re.search(item[0], command)), ("", "hall", "행사장"))
    if room[1] == "hall" and brief.room_id and brief.room_id != "?":
        room = ("", "hall", brief.room_id)
    draft = _generate("", size, room, None)
    if draft.op == "help":
        return draft
    return draft.model_copy(update={"then": "plan", "brief": brief})


_INTERIORS: dict[str, InteriorStyle] = {
    "내추럴우드": "natural", "내츄럴우드": "natural", "모던미니멀": "modern",
    "호텔라운지": "lounge", "아트갤러리": "gallery",
}


def _interior(command: str) -> Intent | None:
    # Only consume complete edit requests. A place name, a search or an event
    # layout containing the same words must still go through its normal path.
    compact = command.replace(" ", "").rstrip(".")
    if re.fullmatch(r"(?:인테리어(?:스타일)?|스타일)(?:을|를)?(?:해제|지워|없애|초기화)(?:해)?(?:줘|주세요)?", compact):
        return Intent(op="style", interior_style="none")
    for label, theme in _INTERIORS.items():
        if re.fullmatch(r"(?:인테리어(?:스타일)?(?:을|를)?)?" + label +
                        r"(?:인테리어|스타일|느낌)?(?:으로|로|을|를)?"
                        r"(?:(?:꾸며|바꿔|적용해?|변경해?|연출해?|해)(?:줘|주세요)?)?", compact):
            return Intent(op="style", interior_style=theme)
    return None


def _lighting(command: str) -> Intent | None:
    compact = command.replace(" ", "").rstrip(".")
    compact = re.sub(r"(?<=\d),(?=\d{3}(?:k|켈빈))", "", compact)
    control = r"(?:조명)?(밝기|색온도)(?:을|를|은|는)?([+-]?\d+(?:\.\d+)?)(%|퍼센트|k|켈빈)?"
    pair = r"(?:(?:,|，|그리고|와|과|하고)?" + control + r")?"
    suffix = r"(?:으로|로)?(?:(?:설정해?|조절해?|맞춰|바꿔|변경해?|해)(?:줘|주세요)?)?"
    if not re.fullmatch(control + pair + suffix, compact):
        return None
    invalid = Intent(op="help", message="조명 밝기는 0~200%, 색온도는 2200~6500K 사이의 정수로 입력해 주세요.")
    values: dict[str, int] = {}
    for label, number, unit in re.findall(control, compact):
        if label in values or not number.isdecimal() or len(number) > 4:
            return invalid
        value = int(number)
        if label == "밝기":
            if unit not in ("", "%", "퍼센트") or value > 200:
                return invalid
        elif unit not in ("", "k", "켈빈") or not 2200 <= value <= 6500:
            return invalid
        values[label] = value
    return Intent(op="lighting", brightness_pct=values.get("밝기"), temperature_k=values.get("색온도"))


def interpret(text: str, active: bool = False, selected: str | None = None, *, allow_model: bool = False) -> Intent:
    """Resolve an utterance without network access unless optional model use is explicitly enabled."""
    raw = text.strip()
    if not raw or len(raw) > 4096 or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", raw):
        return Intent(op="help", message="장소명이나 지도 링크, 편집 요청을 입력해 주세요.")
    links = list(_URL.finditer(raw))
    if len(links) > 1:
        return Intent(op="help", message="지도 링크는 한 번에 하나씩 입력해 주세요.")
    if links:
        link = links[0]
        query = link[0]
        instruction = raw[:link.start()] + " " + raw[link.end():]
        if re.match(r"^\[(네이버\s*지도|구글\s*지도|Google Maps)\]", raw, re.IGNORECASE):
            query = raw[:link.end()]
            instruction = raw[link.end():]
        if event := _plan(instruction.strip(), False, None, query=query):
            return event
        return _start(Intent(op="search", query=query), _action(raw[link.end():].lower(), None))
    clean = " ".join(raw.split()).strip("!?。")
    command = clean.lower()
    if _PAIR.fullmatch(clean) or re.search(r"\d+\.\d+,\s*[+-]?\d+\.\d+", clean):
        return Intent(op="search", query=clean)
    if not clean or re.search(r"^data:|base64,", command):
        return Intent(op="help", message="적용할 작업을 한 가지씩 알려 주세요.")
    if active and (interior := _interior(command)):
        return interior
    if active and (light := _lighting(command)):
        return light
    if event := _plan(clean, active, selected):
        return event
    if re.search(r"하지\s*마|지\s*말|지\s*마(?:세요|요|$)|don't|do not", command):
        return Intent(op="help", message="적용할 작업을 한 가지씩 알려 주세요.")
    size = _SIZE.search(command)
    action = _action(command, selected)
    room = next(((pattern, category, label) for pattern, category, label in _ROOMS
                 if re.search(pattern, command)), None)
    create = re.search(_CREATE, command)
    branch = re.search(r"\S+점(?=(?:을|를|에)?(?:\s|$))", clean)
    if branch and branch[0] == "음식점":
        branch = None
    # "카페" is a template, "카페 이름 본점" is a venue.
    generic = False
    if room and not branch and not re.search(_FIND, command):
        prefix = re.match(rf"(?:\d+\s*(?:인용?|명|석)\s*)?(?:{room[0]})(?:에|\s|$)", command)
        generic = bool(re.fullmatch(room[0], command) or create
                       or (prefix and (_CAPACITY.search(command) or (action and not active))))
    if not size and re.search(r"^(?:가로|세로)\s*\d", command):
        return Intent(op="help", message="가로와 세로를 ‘10 × 8m’처럼 함께 알려 주세요.")
    if size or generic or (create and re.match(r"^(?:새\s*|빈\s*)?(?:방|공간|매장|실내)", command)):
        return _generate(command, size, room, action)
    if not branch and not re.search(_COMPARE, command) and not re.search(_FIND, command):
        option = _option(command)
        if option is not None and any(re.search(pattern, command) for pattern in _KINDS.values()):
            return Intent(op="help", message="수정할 가구를 화면에서 먼저 선택해 주세요.")
        if option is not None and (active or re.search(r"배치|선택|옵션|option|layout|번|^\d{1,3}$", command)):
            if option == 0:
                return Intent(op="help", message="배치안 번호는 1부터 시작합니다.")
            return Intent(op="select", option=option)
    if not branch and create and re.search(r"도면|사진|첨부|이미지|평면도", command):
        if action and action.op in ("add", "arrange", "compare", "walk"):
            return action
        return Intent(op="help", message="참고할 도면이나 실내 사진을 첨부해 주세요.")
    request = re.search(_FIND, command)
    if not active or re.search(r"3d|공간으로|새\s*장소|모델링", command):
        request = request or create
    if branch or request:
        query = clean[:branch.end()] if branch else clean[:request.start()]
        query = re.sub(r"^(?:새\s*장소|장소|검색|찾아줘|search(?: for)?|find|create)\s*[:：]?\s+", "",
                       query or clean, flags=re.IGNORECASE)
        query = re.sub(r"(?:을|를)?\s*(?:3[dD](?:로)?\s*)?(?:공간(?:으로|을)?\s*)?$", "", query).strip()
        if query and not (request and request.start() == 0 and query == clean):
            return _start(Intent(op="search", query=query), action)
    if action:
        return action
    if not active and not re.search(r"해줘|주세요|싶어|안녕|고마워|뭐야|어떻게|^hello$|^hi$", command):
        return Intent(op="search", query=clean)
    if allow_model and active and len(command) <= 1000:
        suggestion = _suggest(clean)
        if suggestion:
            return suggestion
    return Intent(op="help", message="장소를 바꾸려면 ‘장소명 검색해줘’, 편집하려면 ‘의자 두 개 추가’처럼 입력해 주세요.")
