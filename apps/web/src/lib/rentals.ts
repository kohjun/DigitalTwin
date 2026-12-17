import type { components } from "@edt/api-types";
import { request } from "./api";

type S = components["schemas"];
export type Inquiry = S["RentalInquiry"];
export type Receipt = S["RentalReceipt"];
export type Reply = S["RentalReply"];

function post(path: string, body: Inquiry | Reply | null) {
  return request<Receipt>("/rentals" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

export const rentals = {
  list: () => request<Receipt[]>("/rentals", { cache: "no-store" }),
  submit: (body: Inquiry) => post("", body),
  reply: (id: string, body: Reply) => post("/" + id + "/reply", body),
  cancel: (id: string) => post("/" + id + "/cancel", null),
};

const time = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  hourCycle: "h23", timeZone: "Asia/Seoul",
});
export const localTime = (date: string) => time.format(new Date(date));
export const failure = (error: unknown) => error instanceof Error ? error.message : "잠시 후 다시 시도하세요.";
