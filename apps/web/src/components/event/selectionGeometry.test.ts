import test from "node:test";
import assert from "node:assert/strict";
import { copyOffset, moveSelection, quarterTurn, type Movable } from "./selectionGeometry.ts";

function table(id: string, x: number, y: number): Movable {
  return { id, label: id, type: "table", height_m: .72, footprint: {
    shape: "rect", center: [x, y], size: [2, 1], rotation_deg: 0,
  }} as Movable;
}

test("group nudging preserves relative positions and suppresses a zero-distance edit", () => {
  const items = [table("a", 2.314, 4), table("b", 5, 4)];
  assert.deepEqual(moveSelection(items, [0, 0]), []);
  assert.deepEqual(moveSelection(items, [.01, -.1]), [
    { op: "move_object", id: "a", center: [2.324, 3.9] },
    { op: "move_object", id: "b", center: [5.01, 3.9] },
  ]);
  assert.deepEqual(items[0].footprint.center, [2.314, 4]);
});

test("clockwise rotation moves the centres as one unit and includes orientation in the same batch", () => {
  const items = [table("a", 2, 4), table("b", 5, 4)];
  assert.deepEqual(quarterTurn(items), [
    { op: "move_object", id: "a", center: [3.5, 5.5] },
    { op: "rotate_object", id: "a", rotation_deg: 270 },
    { op: "move_object", id: "b", center: [3.5, 2.5] },
    { op: "rotate_object", id: "b", rotation_deg: 270 },
  ]);
  assert.deepEqual(quarterTurn([items[0]], false), [{ op: "rotate_object", id: "a", rotation_deg: 90 }]);
});

test("copy placement avoids occupied and out-of-room candidates, including wide tables", () => {
  const a = table("a", 3, 3), b = table("b", 5.2, 3);
  assert.deepEqual(copyOffset([a], [a, b], ([x]) => x > 0), [0, -1.2]);
  assert.equal(copyOffset([a], [a], () => false), null);
});

test("circles move with a group without unsupported rotation commands", () => {
  const circle = { ...table("c", 5, 4), footprint: { shape: "circle", radius_m: 1, center: [5,4] } } as Movable;
  assert.deepEqual(quarterTurn([circle]), []);
  assert.equal(quarterTurn([table("a", 2, 4), circle]).filter(c => c.op === "rotate_object").length, 1);
});
