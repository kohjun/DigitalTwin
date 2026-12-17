"""Compare timed floor-to-floor movements on an exact set of saved layout revisions."""

import uuid
from functools import cache

from edt_domain.building import Flight, build_tour
from edt_domain.building_flow import (
    BuildingFlowGroup,
    BuildingFlowResult,
    BuildingFlowScenario,
    simulate_building_flow,
)
from edt_domain.compiler import CompileError
from edt_domain.walkthrough import CollisionPolygon
from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from .design_examples import public_building
from .event_models import Layout
from .layout_scope import FloorChoice, LayoutPin, building_geometry, connected_options, read_floor, read_scope


class BuildingFlowRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    additional_layouts: list[LayoutPin] = Field(min_length=1, max_length=7)
    scenario: BuildingFlowScenario


class BuildingFlowPlan(BaseModel):
    floor_id: str
    polygons: list[CollisionPolygon]


class BuildingFlowResponse(BaseModel):
    floors: list[FloorChoice]
    flights: list[Flight]
    plans: list[BuildingFlowPlan]
    result: BuildingFlowResult


class TrialFloor(BaseModel):
    floor_id: str
    floor_name: str


class ArrivalComparison(BaseModel):
    floors: list[TrialFloor]
    plans: list[BuildingFlowPlan]
    flight: Flight
    simultaneous: BuildingFlowResult
    staggered: BuildingFlowResult
    staggered_input: BuildingFlowScenario


@cache
def roof_arrivals() -> ArrivalComparison:
    tour = public_building("roof-house")
    group = BuildingFlowGroup(from_floor="ground", to_floor="roof", count=12)
    simultaneous = BuildingFlowScenario(groups=[group])
    staggered = BuildingFlowScenario(groups=[group.model_copy(update={"end_s": 45})])
    return ArrivalComparison(
        floors=[TrialFloor(floor_id=f.id, floor_name=f.name) for f in tour.floors],
        plans=[BuildingFlowPlan(floor_id=f.id, polygons=f.walk.polygons) for f in tour.floors],
        flight=next(f for f in tour.flights if {f.link.from_floor, f.link.to_floor} == {"ground", "roof"}),
        simultaneous=simulate_building_flow(tour, simultaneous),
        staggered=simulate_building_flow(tour, staggered), staggered_input=staggered,
    )


def register(app: FastAPI, analysis_db, get_or_404):
    path = "/v1/layouts/{layout_id}/revisions/{number}/building-flow"

    @app.get("/v1/examples/roof-house/arrival-trial")
    def public_arrival_trial(response: Response) -> ArrivalComparison:
        response.headers["Cache-Control"] = "public, max-age=300"
        return roof_arrivals()

    @app.get(path + "/options")
    def building_flow_options(layout_id: uuid.UUID, number: int, response: Response, db: analysis_db) -> list[FloorChoice]:
        response.headers["Cache-Control"] = "private, no-store"
        base = read_floor(db, get_or_404(db, Layout, layout_id), number)
        return connected_options(db, base)

    @app.post(path)
    def run_building_flow(layout_id: uuid.UUID, number: int, body: BuildingFlowRequest,
                          response: Response, db: analysis_db) -> BuildingFlowResponse:
        response.headers["Cache-Control"] = "private, no-store"
        base = read_floor(db, get_or_404(db, Layout, layout_id), number)
        selected = read_scope(db, base, body.additional_layouts)
        geometry = building_geometry(selected)
        try:
            tour = build_tour(geometry, {row.floor.id: row.doc for row in selected})
            result = simulate_building_flow(tour, body.scenario)
        except (ValueError, CompileError) as error:
            raise HTTPException(422, str(error)) from error
        return BuildingFlowResponse(floors=[row.choice() for row in selected], flights=tour.flights,
                                   plans=[BuildingFlowPlan(floor_id=floor.id, polygons=floor.walk.polygons) for floor in tour.floors],
                                   result=result)
