"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";

export default function HomeAccess({guest}:{guest:boolean}) {
  return guest ? <div className="gp-access">
    <Link href="/account">로그인</Link>
    <Link className="gp-studio" href="/account?mode=signup">회원가입</Link>
  </div> : <Link className="gp-studio" href="/spaces">내 프로젝트 <ArrowRight size={16} /></Link>;
}
