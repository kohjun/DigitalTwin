type Calibration = {
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  focus?: number;
  previewCount?: number;
};

// The packer stores camera-space xyz, the upper triangle of each 3D
// covariance (xx, xy, xz, yy, yz, zz), then normalized RGBA bytes.
const STRIDE = 40;
const vertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 center;
layout(location=1) in vec3 firstRow;
layout(location=2) in vec3 rest;
layout(location=3) in vec4 rgba;
uniform vec3 eye;
uniform float focus;
uniform vec2 resolution;
uniform vec4 lens;
out vec2 delta;
out vec2 referenceUV;
flat out vec4 color;

void main() {
  vec3 p = center - eye;
  gl_Position = vec4(2., 2., 0., 1.);
  delta = vec2(0.);
  referenceUV = vec2(-1.);
  color = rgba;
  if (p.z <= 0. || rgba.a <= 1. / 255.) return;

  // Project the ellipsoid through the calibrated pinhole Jacobian.
  vec2 ray = p.xy / p.z;
  vec2 pixel = lens.xy * ray + lens.zw;
  // Stabilize the sightline at the captured subject distance without
  // rotating the camera or losing the depth order of the splats.
  if (focus > eye.z && focus > 0.) pixel += lens.xy * eye.xy / (focus - eye.z);
  vec3 dx = vec3(1., 0., -ray.x) * (lens.x / p.z);
  vec3 dy = vec3(0., 1., -ray.y) * (lens.y / p.z);
  mat3 sigma = mat3(firstRow, vec3(firstRow.y, rest.xy), vec3(firstRow.z, rest.yz));
  float xx = dot(dx, sigma * dx) + 0.3;
  float xy = dot(dx, sigma * dy);
  float yy = dot(dy, sigma * dy) + 0.3;

  // Cholesky maps a circular Gaussian onto the projected ellipse.
  // Bound its support where even the peak color contributes < 1 byte.
  float radius = sqrt(2. * log(255. * rgba.a));
  vec2 extent = radius * sqrt(vec2(xx, yy));
  if (any(lessThan(pixel + extent, vec2(0.))) ||
      any(greaterThan(pixel - extent, resolution))) return;
  float a = sqrt(xx);
  float b = xy / a;
  float c = sqrt(max(yy - b * b, 0.));
  delta = radius * (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.);
  vec2 localPixel = mat2(a, b, 0., c) * delta;
  vec2 uv = (pixel + localPixel) / resolution;
  // Inverse project each footprint at its own depth into the reference view.
  referenceUV = (lens.xy * center.xy / center.z + lens.zw + localPixel * p.z / center.z) / resolution;
  gl_Position = vec4(uv * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`;

const fragment = `#version 300 es
precision highp float;
in vec2 delta;
in vec2 referenceUV;
uniform sampler2D reference;
uniform float detail;
flat in vec4 color;
out vec4 result;
void main() {
  float alpha = min(0.99, color.a * exp(-0.5 * dot(delta, delta)));
  if (alpha < 1. / 255.) discard;
  vec2 edge = min(referenceUV, 1. - referenceUV);
  float weight = detail * smoothstep(0., 0.02, min(edge.x, edge.y));
  vec3 rgb = mix(color.rgb, texture(reference, referenceUV).rgb, weight);
  result = vec4(rgb * alpha, alpha);
}`;

function attach(gl: WebGL2RenderingContext, program: WebGLProgram, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("WebGL 셰이더를 생성할 수 없습니다.");
  try {
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) || "WebGL 셰이더 컴파일 실패");
    }
    gl.attachShader(program, shader);
  } finally {
    // An attached shader stays alive until its program is released.
    gl.deleteShader(shader);
  }
}

/** A fixed viewing direction preserves the packer's far-to-near order
 * through every translation. Only the eye uniform changes during a drag. */
export function createGaussianRenderer(canvas: HTMLCanvasElement, data: Uint8Array, camera: Calibration) {
  if (!data.byteLength || data.byteLength % STRIDE !== 0) {
    throw new Error("공간 데이터의 크기가 올바르지 않습니다.");
  }
  const previewCount = camera.previewCount ?? 0;
  const count = data.byteLength / STRIDE - previewCount;
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false });
  if (!gl) throw new Error("이 기기에서 WebGL 2를 사용할 수 없습니다.");
  const program = gl.createProgram();
  const buffer = gl.createBuffer();
  const vao = gl.createVertexArray();
  const previewVao = previewCount ? gl.createVertexArray() : null;
  const texture = gl.createTexture();
  const dispose = () => {
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.useProgram(null);
    gl.deleteVertexArray(vao);
    gl.deleteVertexArray(previewVao);
    gl.deleteBuffer(buffer);
    gl.deleteTexture(texture);
    gl.deleteProgram(program);
  };
  try {
    if (!program || !buffer || !vao || !texture) throw new Error("그래픽 메모리를 할당할 수 없습니다.");
    attach(gl, program, gl.VERTEX_SHADER, vertex);
    attach(gl, program, gl.FRAGMENT_SHADER, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || "WebGL 프로그램 연결 실패");
    }
    gl.useProgram(program);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    if (gl.getError() !== gl.NO_ERROR) throw new Error("공간 데이터를 GPU에 불러올 수 없습니다.");
    for (const layout of [vao, previewVao]) {
      if (!layout) continue;
      gl.bindVertexArray(layout);
      const base = layout === vao ? 0 : count * STRIDE;
      for (let i = 0; i < 4; i++) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, i === 3 ? 4 : 3, i === 3 ? gl.UNSIGNED_BYTE : gl.FLOAT, i === 3, STRIDE, base + i * 12);
        gl.vertexAttribDivisor(i, 1);
      }
    }
    gl.uniform2f(gl.getUniformLocation(program, "resolution"), camera.width, camera.height);
    gl.uniform4f(gl.getUniformLocation(program, "lens"), camera.fx, camera.fy, camera.cx, camera.cy);
    const eye = gl.getUniformLocation(program, "eye");
    const detail = gl.getUniformLocation(program, "detail");
    let hasPhoto = false;
    gl.uniform1f(gl.getUniformLocation(program, "focus"), camera.focus ?? 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 1);
    return {
      setReference(image: ImageBitmap) {
        if (image.width !== camera.width || image.height !== camera.height) {
          throw new Error("촬영 이미지와 카메라 해상도가 맞지 않습니다.");
        }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        hasPhoto = true;
      },
      draw(offset: readonly number[], moving = false) {
        if (gl.isContextLost()) throw new Error("그래픽 연결이 끊어졌습니다. 다시 열어 주세요.");
        gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform3f(eye, offset[0], offset[1], offset[2]);
        // Reduce reference texture bleed at depth discontinuities away from the source view.
        const distance = Math.hypot(...offset) / (camera.focus || 1);
        gl.uniform1f(detail, hasPhoto ? 0.72 * Math.exp(-distance * 26) : 0);
        const preview = moving && previewVao;
        gl.bindVertexArray(preview || vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, preview ? previewCount : count);
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
