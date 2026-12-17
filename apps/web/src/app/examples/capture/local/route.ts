import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export async function GET(request: Request) {
  if (process.env.NODE_ENV !== "development" ||
      !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(request.headers.get("host") ?? "") ||
      request.headers.get("sec-fetch-site") !== "same-origin") {
    return new Response(null, { status: 404 });
  }
  const joint = new URL(request.url).searchParams.get("model") === "joint";
  const file = joint
    ? resolve(process.cwd(), "../../var/gs13/joinus.gmap")
    : resolve(process.cwd(), "../../var/gs11/joinus.gscene");
  try {
    const bytes = joint ? await readFile(resolve(process.cwd(), "../../var/gs13/joinus-path.gmap"))
      .catch(error => {
        if (error.code !== "ENOENT") throw error;
        return readFile(file);
      }) : await readFile(file);
    return new Response(new Uint8Array(bytes), { headers: {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "private, no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
    } });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Response(null, { status: 204 });
    throw error;
  }
}
