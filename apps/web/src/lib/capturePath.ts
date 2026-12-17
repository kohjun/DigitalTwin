import type { Reconstruction } from "./reconstruction";

export type Stop = { index: number; frame?: number; photo: Blob };

// Only the reviewed Joinus recording has known continuity across clips.
// A shared coordinate system alone doesn't imply a continuous take.
export function capturePaths(model: Reconstruction, joinus: boolean) {
  const paths: Stop[][] = [];
  const presets: { path: number; position: number }[] = [];
  const reviewed = joinus && model.stations.map(s => s.id).join() === "1,2,3,4" &&
    model.sequences.map(seq => seq.length).join() === "7,14,14,13";
  model.stations.forEach((_, index) => {
    const sequence = model.sequences[index];
    if (!reviewed || index === 0 || index === 3) paths.push([]);
    const path = paths[paths.length - 1];
    const middle = reviewed ? [3,8,7,6][index] : Math.floor(sequence.length / 2);
    if (!sequence.length) {
      presets.push({ path: paths.length - 1, position: 0 });
      path.push({ index, photo: model.photos[index] });
      return;
    }
    sequence.forEach((photo, frame) => {
      // Omit visibly motion-blurred frames, keeping all poses in the survey.
      if (reviewed && ((index === 0 && frame < 2) || (index === 2 && frame === 2) ||
          (index === 3 && frame < 3))) return;
      if (frame === middle) presets.push({ path: paths.length - 1, position: path.length });
      path.push({ index, frame, photo });
    });
  });
  return { paths, presets, initial: presets[reviewed ? 1 : 0] };
}
