"""Opt-in, workspace-scoped furniture specifications for immutable uploaded GLBs."""

import uuid

from edt_domain.commands import AddObject, Command, UpdateObject
from edt_domain.schema import LayoutDoc
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select

from .dto import AssetOut, InstallationProp, TeamProp, TeamPropSpec
from .models import Venue, VenueAsset


class PublishProp(BaseModel):
    base_revision: int = Field(ge=0)
    listed: bool = True
    spec: TeamPropSpec


class UseProp(BaseModel):
    revision: int = Field(ge=1)


def edition_asset(db, source: VenueAsset, venue_id: uuid.UUID) -> VenueAsset:
    # Callers hold the original asset's row lock. Retries share one immutable
    # edition per venue and all editions reference the same stored file.
    entry = source.meta["team_catalog"]
    local_id = uuid.uuid5(source.id, f"{venue_id}/{entry['revision']}")
    asset = db.get(VenueAsset, local_id)
    if asset is None:
        asset = VenueAsset(id=local_id, venue_id=venue_id, kind=source.kind, uri=source.uri,
                           mime=source.mime, sha256=source.sha256,
                           meta={"filename": source.meta.get("filename", "model.glb"), "team_copy": entry})
        db.add(asset)
    return asset


def pin_model_commands(db, venue_id: uuid.UUID, commands: list[Command]) -> list[Command]:
    refs = {}
    for index, cmd in enumerate(commands):
        obj = cmd.object if isinstance(cmd, AddObject) else cmd
        if isinstance(cmd, (AddObject, UpdateObject)) and obj.model_asset_id:
            try:
                refs[index] = uuid.UUID(obj.model_asset_id)
            except ValueError:
                continue
    if not refs:
        return commands
    originals = db.scalars(select(VenueAsset).where(VenueAsset.id.in_(set(refs.values())),
        VenueAsset.venue_id == venue_id, VenueAsset.kind == "prop_glb", VenueAsset.meta.has_key("team_catalog")
    ).order_by(VenueAsset.id).with_for_update())
    pinned = {src.id: str(edition_asset(db, src, venue_id).id) for src in originals}
    effective = list(commands)
    for index, original in refs.items():
        if original in pinned:
            cmd = commands[index]
            change = {"model_asset_id": pinned[original]}
            if isinstance(cmd, AddObject):
                change = {"object": cmd.object.model_copy(update=change)}
            effective[index] = cmd.model_copy(update=change)
    return effective


def installation_props(db, doc: LayoutDoc, venue_id: uuid.UUID, *, publishing=False) -> dict[str, InstallationProp]:
    handles = {}
    for item in doc.objects:
        if item.model_asset_id:
            try:
                handles[item.id] = uuid.UUID(item.model_asset_id)
            except ValueError:
                continue
    if not handles:
        return {}
    local = db.execute(select(VenueAsset.id, VenueAsset.meta).where(
        VenueAsset.id.in_(set(handles.values())), VenueAsset.venue_id == venue_id, VenueAsset.kind == "prop_glb"))
    editions = {}
    for key, meta in local:
        raw = meta.get("team_copy") or meta.get("team_catalog")
        if raw:
            editions[key] = TeamProp.model_validate(raw)
    if not editions:
        return {}
    # A copied edition fixes the measured dimensions. Publication preferences
    # belong to the original GLB, including when earlier editions are placed.
    origins = select(VenueAsset.id, VenueAsset.meta["team_catalog"]).where(
        VenueAsset.id.in_({e.source_asset_id for e in editions.values()})).order_by(VenueAsset.id)
    if publishing:
        origins = origins.with_for_update(read=True)
    policies = {key: TeamProp.model_validate(raw).spec for key, raw in db.execute(origins) if raw}
    result = {}
    for item in doc.objects:
        if edition := editions.get(handles.get(item.id)):
            spec = edition.spec
            policy = policies.get(edition.source_asset_id)
            show_model = policy and policy.customer_model == "include" and item.footprint.shape != "polygon"
            result[item.id] = InstallationProp(name=spec.name, revision=edition.revision, width_m=spec.width_m,
                depth_m=spec.depth_m, height_m=spec.height_m, measurement_basis=spec.measurement_basis,
                customer_model="include" if show_model else "footprint", model_credit=policy.model_credit if policy else None)
    return result


def register(app: FastAPI, db_dependency, storage):
    def require_workspace(db):
        if not db.info.get("workspace_id"):
            raise HTTPException(401, "팀 가구 카탈로그를 사용하려면 워크스페이스에 로그인하세요")

    def lock_source(db, asset_id):
        require_workspace(db)
        source = db.scalar(select(VenueAsset).where(VenueAsset.id == asset_id,
                           VenueAsset.kind == "prop_glb").with_for_update())
        if source is None or "team_copy" in source.meta:
            raise HTTPException(404, "등록할 가구 원본을 찾을 수 없습니다")
        return source

    @app.get("/v1/team-props")
    def list_props(db: db_dependency) -> list[TeamProp]:
        require_workspace(db)
        entries = db.scalars(select(VenueAsset.meta["team_catalog"]).where(
            VenueAsset.kind == "prop_glb", VenueAsset.meta["team_catalog"]["listed"].as_boolean().is_(True)
        ).order_by(VenueAsset.meta["team_catalog"]["spec"]["name"].as_string(), VenueAsset.id))
        return [TeamProp.model_validate(entry) for entry in entries]

    @app.put("/v1/team-props/{asset_id}")
    def publish(asset_id: uuid.UUID, body: PublishProp, db: db_dependency) -> TeamProp:
        source = lock_source(db, asset_id)
        previous = source.meta.get("team_catalog")
        revision = previous["revision"] if previous else 0
        if previous and previous["spec"] == body.spec.model_dump() and previous["listed"] == body.listed:
            return TeamProp.model_validate(previous)
        if body.base_revision != revision:
            raise HTTPException(409, "팀 가구 규격이 변경되었습니다. 최신 규격을 확인하세요")
        if not previous and not body.listed:
            raise HTTPException(404, "등록된 팀 가구가 없습니다")
        if body.listed and not storage.path(source.uri).is_file():
            raise HTTPException(422, "등록할 GLB 파일을 찾을 수 없습니다")
        entry = TeamProp(source_asset_id=asset_id, revision=revision + 1, listed=body.listed, spec=body.spec)
        source.meta = {**source.meta, "team_catalog": entry.model_dump(mode="json")}
        db.commit()
        return entry

    @app.post("/v1/venues/{venue_id}/team-props/{asset_id}")
    def use_prop(venue_id: uuid.UUID, asset_id: uuid.UUID, body: UseProp, db: db_dependency) -> AssetOut:
        source = lock_source(db, asset_id)
        entry = source.meta.get("team_catalog")
        if not entry or not entry["listed"] or not db.get(Venue, venue_id):
            raise HTTPException(404, "이 공간에서 가져올 팀 가구를 찾을 수 없습니다")
        if body.revision != entry["revision"]:
            raise HTTPException(409, "팀 가구 규격이 변경되었습니다. 최신 규격을 확인하세요")
        if not storage.path(source.uri).is_file():
            raise HTTPException(422, "가져올 GLB 파일을 찾을 수 없습니다")
        asset = edition_asset(db, source, venue_id)
        db.commit()
        return AssetOut.from_asset(asset)
