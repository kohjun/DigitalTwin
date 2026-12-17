import { NextResponse, type NextRequest } from "next/server";

// Local replay and lightmap exports are deliberately kept outside the hosted catalog.
export function proxy(request: NextRequest) {
  if (process.env.NODE_ENV === "development") return NextResponse.next();
  if (request.nextUrl.pathname === "/walkthrough") return NextResponse.next();
  return new NextResponse(null, { status: 404, headers: { "Cache-Control": "private, no-store" } });
}

export const config = { matcher: ["/runs/:path*", "/walkthrough/:path*"] };
