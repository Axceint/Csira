import { WORLD_SIDE } from "./messages";

/** Per sprite: x, y, diameter, heading, red, green, blue, alpha, kind. */
export const FLOATS = 9;
export const CREATURE = 0;
export const DOT = 1;
export const RING = 2;

const VERTEX = `#version 300 es
in vec2 pos; in float diameter; in float heading; in vec4 tint; in float kind;
uniform vec2 scale; uniform float pixels; uniform float time;
out vec4 vTint; out float vKind; out vec2 vDir; out float vBeat;
void main() {
  vec2 p = (pos / ${WORLD_SIDE}.0 * 2.0 - 1.0) * scale;
  gl_Position = vec4(p.x, -p.y, 0.0, 1.0);
  gl_PointSize = diameter * pixels;
  vTint = tint; vKind = kind; vDir = vec2(cos(heading), sin(heading));
  // Each cell beats out of step with its neighbours. Zero time holds it still.
  vBeat = time > 0.0 ? time * 3.0 + float(gl_VertexID) * 1.7 : 0.0;
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in vec4 vTint; in float vKind; in vec2 vDir; in float vBeat;
out vec4 color;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float a;
  if (vKind < 0.5) {
    // Body in the creature's own frame: a soft cell, longer than wide, with a nucleus.
    vec2 q = vec2(dot(p, vDir), dot(p, vec2(-vDir.y, vDir.x)));
    float ripple = vBeat > 0.0 ? 0.06 * sin(atan(q.y, q.x) * 5.0 + vBeat) : 0.0;
    float r = length(q * vec2(1.25, 1.75)) * (1.0 + ripple);
    float body = 1.0 - smoothstep(0.75, 1.0, r);
    float membrane = smoothstep(0.55, 0.85, r) * body;
    float nucleus = 1.0 - smoothstep(0.1, 0.22, length(q - vec2(0.3, 0.0)));
    a = body * 0.35 + membrane * 0.55 + nucleus * 0.6;
  } else if (vKind < 1.5) {
    a = 1.0 - smoothstep(0.2, 1.0, length(p));
  } else {
    float r = length(p);
    a = smoothstep(0.86, 0.93, r) * (1.0 - smoothstep(0.95, 1.0, r)) + (1.0 - step(0.93, r)) * 0.08;
  }
  color = vec4(vTint.rgb, vTint.a * min(a, 1.0));
}`;

export function createRenderer(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("webgl2", { antialias: false, alpha: false });
  if (!context) throw new Error("this browser has no WebGL 2");
  const gl = context;

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
    return shader;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link");
  gl.useProgram(program);

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  let offset = 0;
  for (const [name, size] of [["pos", 2], ["diameter", 1], ["heading", 1], ["tint", 4], ["kind", 1]] as const) {
    const location = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, FLOATS * 4, offset * 4);
    offset += size;
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0.02, 0.031, 0.027, 1);

  const scale = gl.getUniformLocation(program, "scale");
  const pixels = gl.getUniformLocation(program, "pixels");
  const time = gl.getUniformLocation(program, "time");
  /** CSS pixels: side of the square habitat and its top-left corner. */
  const view = { side: 0, left: 0, top: 0 };

  function resize() {
    const ratio = Math.min(devicePixelRatio, 2);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    gl.viewport(0, 0, canvas.width, canvas.height);
    view.side = Math.min(width, height);
    view.left = (width - view.side) / 2;
    view.top = (height - view.side) / 2;
    gl.uniform2f(scale, view.side / width, view.side / height);
    gl.uniform1f(pixels, (view.side / WORLD_SIDE) * ratio);
  }
  addEventListener("resize", resize);
  resize();

  return {
    view,
    draw(sprites: Float32Array, count: number, seconds: number) {
      gl.uniform1f(time, seconds);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bufferData(gl.ARRAY_BUFFER, sprites.subarray(0, count * FLOATS), gl.STREAM_DRAW);
      gl.drawArrays(gl.POINTS, 0, count);
    },
  };
}
