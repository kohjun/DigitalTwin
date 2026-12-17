import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { ExampleTrial, LayoutObject, Point } from "@/lib/api";
import { AisleOverlay } from "./AisleOverlay";
import { MeasuredPlan } from "./MeasuredPlan";
import { SightlineOverlay } from "./SightlineReport";

function adjustedItem(item: LayoutObject, trial: ExampleTrial, value: number): LayoutObject {
  if (!trial.control.object_ids.includes(item.id) || item.footprint.shape === "polygon") return item;
  const footprint = item.footprint;
  const color = "#287664";
  if (trial.adjustment === "width" && footprint.shape === "rect") {
    return { ...item, color, footprint: { ...footprint, size: [value / 100, footprint.size[1]] } };
  }
  const distance = (value - trial.value_cm) / 100;
  const [x, y] = footprint.center;
  const dx = trial.adjustment === "east" ? distance : trial.adjustment === "west" ? -distance : 0;
  const dy = trial.adjustment === "north" ? distance : 0;
  return { ...item, color, footprint: { ...footprint, center: [x + dx, y + dy] } };
}

export default function TrialDrawing({ trial, value, ready, change }: {
  trial: ExampleTrial; value: number; ready: boolean; change: (value: number) => void;
}) {
  const drag = useRef<{ pointer: number; start: number; value: number } | null>(null);
  const grip = useRef<SVGGElement>(null);
  const [unitsPerPixel, setUnitsPerPixel] = useState(.035);
  const { control, adjustment } = trial;
  const objects = trial.layout.objects?.map(item => adjustedItem(item, trial, value));
  const footprint = objects?.find(item => item.id === control.object_ids[0])?.footprint;
  const anchor = footprint && footprint.shape !== "polygon" ? footprint.center : null;
  const vertical = adjustment === "north";
  const handleX = anchor ? anchor[0] + (adjustment === "width" && footprint?.shape === "rect" ? footprint.size[0] / 2 : 0) : 0;
  const layout = { name: trial.name, doc: { ...trial.layout, objects },
    report: { ...trial.report, dimensions: ready ? trial.report.dimensions?.filter(d => d.id === control.measurement_id) : [] } };

  useEffect(() => {
    const target = grip.current;
    const svg = target?.ownerSVGElement;
    if (!target || !svg) return;
    const resize = () => {
      const scale = svg.getScreenCTM()?.a;
      if (scale && scale > 0) setUnitsPerPixel(1 / scale);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(svg);
    // Mobile browsers can start panning on SVG shapes despite their touch-action.
    // Reserve just the movable objects for the drag. The rest of the page still scrolls.
    const startTouch = (event: TouchEvent) => {
      if (event.touches.length === 1 && event.cancelable) event.preventDefault();
    };
    target.addEventListener("touchstart", startTouch, { passive: false });
    return () => {
      observer.disconnect();
      target.removeEventListener("touchstart", startTouch);
    };
  }, [trial.floor.id, trial.name]);

  function coordinate(event: PointerEvent<SVGGElement>) {
    // Use the plan coordinates, not the moving grip's local origin.
    const ctm = event.currentTarget.ownerSVGElement?.getScreenCTM();
    if (!ctm) return null;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse());
    return vertical ? -p.y : p.x;
  }
  function move(event: PointerEvent<SVGGElement>) {
    const origin = drag.current;
    const cursor = coordinate(event);
    if (!origin || event.pointerId !== origin.pointer || cursor == null) return;
    const factor = adjustment === "width" ? 2 : adjustment === "west" ? -1 : 1;
    const steps = Math.round((cursor - origin.start) * 100 * factor / control.step_cm);
    change(Math.max(control.minimum_cm, Math.min(control.maximum_cm, origin.value + steps * control.step_cm)));
  }
  return <MeasuredPlan floor={trial.floor} layout={layout} labelDimensions showPathKey={control.metric === "aisle"}>
    {ready && trial.layout.aisle_paths?.map(p => <AisleOverlay key={p.id} label={p.label} points={p.points as Point[]}
      result={trial.report.aisle_paths?.find(r => r.id === p.id)} />)}
    {ready && <SightlineOverlay results={trial.report.sightlines} />}
    {anchor && <g ref={grip} className="trial-drag-target" aria-hidden="true"
      onPointerDown={event => {
        const start = coordinate(event);
        if (start == null || !event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, start, value };
      }} onPointerMove={move} onPointerUp={event => {
        if (drag.current?.pointer !== event.pointerId) return;
        move(event);
        drag.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
      }} onPointerCancel={event => {
        if (drag.current?.pointer === event.pointerId) { change(drag.current.value); drag.current = null; }
      }} onLostPointerCapture={() => { drag.current = null; }}>
      {objects?.filter(o => control.object_ids.includes(o.id)).map(({ id, footprint: f }) => {
        if (f.shape === "circle") return <circle key={id} cx={f.center[0]} cy={f.center[1]} r={f.radius_m} fill="transparent" stroke="none" />;
        if (f.shape !== "rect") return null;
        const [x, y] = f.center;
        return <rect key={id} x={x - f.size[0] / 2} y={y - f.size[1] / 2} width={f.size[0]} height={f.size[1]}
          transform={`rotate(${f.rotation_deg ?? 0} ${x} ${y})`} fill="transparent" stroke="none" />;
      })}
      <g className="trial-grip" transform={`translate(${handleX} ${anchor[1]}) rotate(${vertical ? 90 : 0}) scale(${unitsPerPixel})`}>
        <circle r="24" fill="transparent" stroke="none" />
        <circle r="14" fill="#204c3e" stroke="white" strokeWidth="2" />
        <path d="M-7.5 0h15 M-4 3.5L-7.5 0 -4 -3.5 M4 3.5L7.5 0 4 -3.5"
          fill="none" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </g>}
  </MeasuredPlan>;
}
