"use client";

import { MapPin, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { placeStartPath } from "@/lib/projectStartPaths";
import "./place-search.css";

export const pendingQuery = "groundplan.place-query.v1";
export const savedPlace = "groundplan.place-sketch.v1";

export default function PlaceSearch({ search, busy = false, initialQuery = "" }: {
  search?: (value: string) => void;
  busy?: boolean;
  initialQuery?: string;
}) {
  const router = useRouter();
  const [text, setText] = useState(initialQuery);
  const [error, setError] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!text.trim()) return setError("장소명, 주소 또는 지도 링크를 입력하세요.");
    if (search) return search(text.trim());
    try {
      // Keep private coordinates and URL parameters out of browser history and access logs.
      sessionStorage.setItem(pendingQuery, text.trim());
      router.push(placeStartPath);
    } catch {
      setError("탭 저장을 사용할 수 없습니다. 장소 검색 화면에서 직접 입력하세요.");
    }
  }
  return <search className="place-search">
    <form action={placeStartPath} method="post" onSubmit={submit} aria-label="장소 검색">
      <label htmlFor="place-query"><MapPin size={20} aria-hidden="true" />
        <span className="place-sr">장소명, 주소, 위도와 경도 또는 네이버·구글 지도 링크</span>
      </label>
      <input id="place-query" type="search" name="query" enterKeyHint="search" required maxLength={4096}
        autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false}
        placeholder="장소명, 주소 또는 지도 링크" value={text.replace(/[\r\n]+/g," ")} readOnly={busy}
        onChange={e=>{setText(e.target.value);setError("");}}
        onPaste={event=>{
          const content=event.clipboardData.getData("text");
          if (!busy && /[\r\n]/.test(content) && /https?:\/\//.test(content)) {
            event.preventDefault();
            // Keep name and address on separate lines for the server's share-text parser.
            setText(content.trim().slice(0,4096));
            setError("");
          }
        }} />
      <button type="submit" disabled={busy}><Search size={17} aria-hidden="true"/>{busy ? "처리 중" : "검색"}</button>
    </form>
    {error && <p role="alert">{error} {!search && <a href={placeStartPath}>장소 검색 열기</a>}</p>}
  </search>;
}
