"""배치 편집기에 저장할 동영상 주소. 서버에서 외부 영상을 요청하지 않는다."""

import re
from typing import Annotated
from urllib.parse import parse_qsl, urlsplit

from pydantic import AfterValidator, StringConstraints

_YOUTUBE = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}
_SHORT = {"youtu.be", "www.youtu.be"}
_EMBED = {"youtube-nocookie.com", "www.youtube-nocookie.com"}
_MESSAGE = "유튜브 링크 또는 HTTPS·사이트 내 MP4/WebM 영상 주소를 입력하세요"


def _check_url(value: str) -> str:
    if re.search(r"[\s\x00-\x1f\x7f\\]", value) or value.startswith("//"):
        raise ValueError(_MESSAGE)
    try:
        parts = urlsplit(value)
        host, port = parts.hostname, parts.port
    except ValueError as exc:
        raise ValueError(_MESSAGE) from exc
    local = value.startswith("/")
    if local and any(segment.lower().replace("%2e", ".") in {".", ".."} for segment in parts.path.split("/")):
        raise ValueError(_MESSAGE)
    if not local and (parts.scheme != "https" or not host or parts.username is not None):
        raise ValueError(_MESSAGE)
    if host in _YOUTUBE | _SHORT | _EMBED:
        if port not in (None, 443):
            raise ValueError(_MESSAGE)
        path = parts.path.removesuffix("/")
        if host in _SHORT:
            video_id = path.removeprefix("/")
        elif host in _YOUTUBE and path == "/watch":
            video_id = next((v for k, v in parse_qsl(parts.query, keep_blank_values=True) if k == "v"), "")
        else:
            route = "embed" if host in _EMBED else "(?:shorts|embed|live)"
            match = re.fullmatch(rf"/{route}/([^/]+)", path)
            video_id = match[1] if match else ""
        if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
            raise ValueError(_MESSAGE)
    elif not parts.path.lower().endswith((".mp4", ".webm")):
        raise ValueError(_MESSAGE)
    return value


VideoURL = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2048), AfterValidator(_check_url)]
