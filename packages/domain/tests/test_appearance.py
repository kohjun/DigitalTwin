import pytest
from edt_domain.commands import Command, apply_commands
from edt_domain.schema import LayoutDoc
from pydantic import TypeAdapter, ValidationError


COMMAND = TypeAdapter(Command)
STYLE = {
    "wall_color": "#f6EFE4", "floor_color": "#865521", "floor_finish": "oak",
    "light": "warm", "exposure": 1, "saturation": 1, "contrast": 1,
}


@pytest.mark.parametrize("limits", [
    {"exposure": 0.5, "saturation": 0, "contrast": 0.6},
    {"exposure": 1.6, "saturation": 1.5, "contrast": 1.4},
])
def test_appearance_is_reversible_and_legacy_layouts_keep_their_shape(limits):
    original = LayoutDoc(schema_version="1.0")
    assert "appearance" not in original.model_dump()
    style = {**STYLE, **limits}
    command = COMMAND.validate_python({"op": "set_appearance", "appearance": style})
    saved = apply_commands(original, [command])
    assert LayoutDoc.model_validate_json(saved.model_dump_json()).appearance.model_dump() == style
    reset = COMMAND.validate_python({"op": "set_appearance", "appearance": None})
    assert apply_commands(saved, [reset]).model_dump_json() == original.model_dump_json()


@pytest.mark.parametrize("invalid", [
    {"wall_color": "#fff"}, {"floor_color": "112233"}, {"floor_color": "#FFFFFF00"},
    {"floor_finish": "carpet"}, {"light": "dark"}, {"contrast": 0.59}, {"contrast": 1.41},
    {"saturation": -0.01}, {"saturation": 1.51}, {"exposure": 0.49}, {"exposure": 1.61},
    {"exposure": float("nan")}, {"contrast": True}, {"saturation": "1"}, {"unknown": 1},
])
def test_appearance_rejects_invalid_commands(invalid):
    with pytest.raises(ValidationError):
        COMMAND.validate_python({"op": "set_appearance", "appearance": {**STYLE, **invalid}})


def test_appearance_reset_must_be_explicit():
    with pytest.raises(ValidationError):
        COMMAND.validate_python({"op": "set_appearance"})
