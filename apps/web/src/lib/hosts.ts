import type { components } from "@edt/api-types";
import { request } from "./api";

type Schema = components["schemas"];
export type HostDesk = Schema["HostDesk"];
export type HostRecord = Schema["HostRecord"];
export type HostDecision = Schema["HostReview"]["decision"];

function write(path: string, body: Schema["HostApplication"] | Schema["HostUpdate"] | Schema["HostReview"], method = "POST") {
  return request<HostRecord>("/hosts" + path, {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

export const hosts = {
  desk: () => request<HostDesk>("/hosts", { cache: "no-store" }),
  apply: (body: Schema["HostApplication"]) => write("", body),
  update: (id: string, body: Schema["HostUpdate"]) => write("/" + id, body, "PUT"),
  review: (id: string, body: Schema["HostReview"]) => write("/" + id + "/review", body),
};
