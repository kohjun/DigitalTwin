import type { components } from "@edt/api-types";
import { request } from "./api";

type Schemas = components["schemas"];
export type CollectionItem = Schemas["CollectionItem"];
export type CollectionDetail = Schemas["CollectionDetail"];
export type Category = CollectionItem["category"];
export type LocationFields = Schemas["PublicLocation"];
export type PublicationInput = Schemas["PublishInput"];
export type Publication = Schemas["MyPublication"];
export type SuggestionInput = Schemas["SuggestionInput"];
export type CommunityNote = Schemas["CommunityNote"];
type Reaction = Schemas["ReactionOut"];
type Filters = {q?: string; category?: Category; place_key?: string; saved?: boolean; liked?: boolean; official_only?: boolean; offset?: number};

const root = "/collections";
const own = "/studio/publications";
const get = <T>(path: string) => request<T>(path, {cache: "no-store"});
const write = <T>(path: string, body: unknown, method = "POST") => request<T>(path, {
  method, headers: {"content-type": "application/json"}, body: JSON.stringify(body),
});

export const collections = {
  list(params: Filters = {}) {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v != null && v !== false && v !== "") query.set(k, String(v));
    }
    return get<CollectionItem[]>(root + "?" + query);
  },
  get: (id: string) => get<CollectionDetail>(root + "/" + encodeURIComponent(id)),
  availability: (ids: string[]) => write<Record<string, string>>(root + "/availability", {ids}),
  react: (id: string, body: Partial<Pick<Reaction, "liked" | "saved">>) =>
    write<Reaction>(root + "/" + id + "/reaction", body, "PUT"),
  copy: (id: string, request_id: string) =>
    write<Schemas["CopyReceipt"]>(root + "/" + id + "/copy", {request_id}),
  report: (id: string, message: string) => write<void>(root + "/" + id + "/reports", {message}),
  suggest: (id: string, body: SuggestionInput) => write<void>(root + "/" + id + "/suggestions", body),
  preview: (layout_id: string, revision: number) =>
    write<Schemas["PublicationPreview"]>(own + "/preview", {layout_id, revision}),
  publish: (body: PublicationInput) => write<Schemas["PublicationReceipt"]>(own, body),
  mine: () => get<Publication[]>(own),
  correct: (id: string, body: LocationFields) => write<void>(own + "/" + id, body, "PATCH"),
  withdraw: (id: string) => request<void>(own + "/" + id, {method: "DELETE"}),
  decide: (id: string, note: string, decision: "accept" | "reject") =>
    write<Schemas["DecisionOut"]>(own + "/" + id + "/notes/" + note + "/" + decision, {}),
};
