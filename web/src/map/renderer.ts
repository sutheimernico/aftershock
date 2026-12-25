/** WebGL2 drawing of the panel, the tracks and the trains. */
import type { Atlas } from "../world";
import { LAMP_RED, LAMP_WHITE, LAMP_YELLOW, PANEL, SEAM, TRACK, rgb } from "../theme";
import type { Camera } from "./camera";
import { STRIDE } from "./traffic";

const vec3 = (hex: string) => `vec3(${rgb(hex).map((v) => v.toFixed(4)).join(",")})`;

const TO_CLIP = `
uniform vec4 uView;   // centre x, y in map metres, scale in device pixels per metre, device pixel ratio
uniform vec4 uScreen; // size, focus point, all in device pixels
vec2 toPixels(vec2 map) { return uScreen.zw + (map - uView.xy) * uView.z; }
vec4 toClip(vec2 pixels) { return vec4(pixels / uScreen.xy * 2.0 - 1.0, 0.0, 1.0); }
`;

const PANEL_VERTEX = `#version 300 es
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

const PANEL_FRAGMENT = `#version 300 es
precision highp float;
uniform vec4 uView; uniform vec4 uScreen;
out vec4 color;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 map = (gl_FragCoord.xy - uScreen.zw) / uView.z;
  // Tiles keep 44 to 88 pixels: the grid doubles when it gets too fine.
  float size = 44.0 * uView.w / uView.z;
  float tile = exp2(ceil(log2(size)));
  vec2 cell = (map + uView.xy) / tile;
  vec2 id = floor(cell), f = fract(cell) * tile * uView.z;
  float edge = tile * uView.z;
  vec3 c = ${vec3(PANEL)} * (0.985 + 0.03 * hash(id));
  float seam = max(step(f.x, uView.w), step(f.y, uView.w));
  float bevel = max(step(edge - uView.w * 1.0, f.y), step(edge - uView.w, f.x));
  c = mix(c, ${vec3(SEAM)}, seam * 0.85);
  c += bevel * (1.0 - seam) * 0.022;
  vec2 q = gl_FragCoord.xy / uScreen.xy - vec2(0.45, 0.6);
  color = vec4(c * (1.03 - 0.16 * dot(q, q)), 1.0);
}`;

const TRACK_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec4 segment; // both ends
layout(location = 1) in vec2 info;    // section, traffic rank 0..1
${TO_CLIP}
uniform sampler2D uLight;
uniform float uPass; // 0 groove, 1 line, 2 light
out float vSide; out float vLight; out float vRank; out float vWidth;
void main() {
  vec2 a = toPixels(segment.xy), b = toPixels(segment.zw);
  vec2 along = b - a; float len = max(length(along), 0.001); along /= len;
  vec2 normal = vec2(-along.y, along.x);
  int s = int(info.x);
  vLight = texelFetch(uLight, ivec2(s & 255, s >> 8), 0).r;
  vRank = info.y;
  float zoom = clamp(log2(uView.z / uView.w / 0.001) / 5.0, 0.0, 1.0);
  float width = (mix(0.7, 1.7, info.y) + zoom * 1.6) * uView.w;
  if (uPass < 0.5) width += 1.6 * uView.w;
  if (uPass > 1.5) { width = vLight > 0.004 ? width * 0.8 + (2.4 + 3.4 * vLight) * uView.w : 0.0; }
  vWidth = width;
  float side = (gl_VertexID & 1) == 0 ? -1.0 : 1.0;
  float end = gl_VertexID < 2 ? 0.0 : 1.0;
  float half_ = width * 0.5 + 0.75;
  vSide = side * half_;
  vec2 p = mix(a, b, end) + normal * side * half_ + along * (end * 2.0 - 1.0) * width * 0.25;
  gl_Position = width == 0.0 ? vec4(2.0) : toClip(p);
}`;

const TRACK_FRAGMENT = `#version 300 es
precision highp float;
uniform float uPass;
in float vSide; in float vLight; in float vRank; in float vWidth;
out vec4 color;
void main() {
  float cover = clamp(vWidth * 0.5 + 0.5 - abs(vSide), 0.0, 1.0);
  if (uPass < 0.5) color = vec4(${vec3("#2c352e")}, cover * mix(0.25, 0.55, vRank));
  else if (uPass < 1.5) color = vec4(${vec3(TRACK)}, cover * mix(0.34, 0.92, vRank));
  else {
    vec3 lit = mix(${vec3(LAMP_YELLOW)}, ${vec3(LAMP_RED)}, smoothstep(0.45, 0.85, vLight));
    color = vec4(lit, cover * smoothstep(0.0, 0.12, vLight));
  }
}`;

const PLACE_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec3 place; // x, y, rank 0..1
${TO_CLIP}
out vec2 vAt; out float vSize;
void main() {
  float zoom = clamp(log2(uView.z / uView.w / 0.001) / 5.0, 0.0, 1.0);
  float size = (place.z * 6.0 + zoom * 7.0 - 2.6) * uView.w;
  vSize = size;
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vAt = corner * (size * 0.5 + 2.0);
  gl_Position = size < 1.6 * uView.w ? vec4(2.0) : toClip(toPixels(place.xy) + vAt);
}`;

const PLACE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt; in float vSize; out vec4 color;
void main() {
  float d = max(abs(vAt.x), abs(vAt.y)) - vSize * 0.5;
  float border = clamp(1.5 - d, 0.0, 1.0), face = clamp(0.5 - d, 0.0, 1.0);
  color = vec4(mix(${vec3("#1d241f")}, ${vec3("#8c9a89")}, face), border);
}`;

const TRAIN_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 at;
layout(location = 1) in vec4 state; // delay, extra, category, highlight
${TO_CLIP}
uniform float uExtra; // 1: lamps show the extra delay only
out vec2 vAt; out float vRadius; out float vLevel; flat out float vDim; out float vHot;
void main() {
  float minutes = mix(state.x, state.y, uExtra);
  float yellow = smoothstep(2.0, 4.0, minutes), red = smoothstep(12.0, 18.0, minutes);
  vLevel = yellow + red;
  float zoom = clamp(log2(uView.z / uView.w / 0.001) / 5.0, 0.0, 1.0);
  float base = state.z < 0.5 ? 1.95 : 1.35;
  float radius = base + zoom * 3.2 + yellow * 1.25 + red * 1.0;
  // With a closure, trains it does not touch step back: white would read as "on time".
  vDim = state.w < 0.5 ? 1.0 : state.w < 1.5 && uExtra > 0.5 && minutes < 1.0 ? 0.35 : 0.0;
  if (state.w > 1.5) radius += 2.0;
  vHot = state.w > 1.5 ? 1.0 : 0.0;
  vRadius = radius * uView.w;
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vAt = corner * (vRadius * 2.4 + 2.0);
  gl_Position = toClip(toPixels(at) + vAt);
}`;

const TRAIN_FRAGMENT = `#version 300 es
precision highp float;
uniform vec4 uView;
in vec2 vAt; in float vRadius; in float vLevel; flat in float vDim; in float vHot;
out vec4 color;
void main() {
  float d = length(vAt);
  vec3 lit = mix(${vec3(LAMP_WHITE)}, ${vec3(LAMP_YELLOW)}, clamp(vLevel, 0.0, 1.0));
  lit = mix(lit, ${vec3(LAMP_RED)}, clamp(vLevel - 1.0, 0.0, 1.0));
  float bezel = 1.1 * uView.w * (0.55 + 0.45 * clamp(vLevel, 0.0, 1.0));
  float glass = clamp(vRadius + 0.5 - d, 0.0, 1.0);
  float ring = clamp(vRadius + bezel + 0.5 - d, 0.0, 1.0);
  // The lamp is brightest where the filament sits.
  vec3 face = mix(lit, vec3(1.0), 0.45 * smoothstep(vRadius * 0.7, 0.0, d) * clamp(vLevel, 0.0, 1.0));
  float spill = clamp(vLevel, 0.0, 1.0) * 0.30 * pow(clamp(1.0 - (d - vRadius) / (vRadius * 1.4), 0.0, 1.0), 2.0);
  vec3 c = mix(${vec3("#1d241f")}, face, glass);
  float a = max(ring, spill);
  if (ring < spill) c = lit;
  if (vHot > 0.5) { float o = clamp(1.0 - abs(d - vRadius - bezel - 1.5 * uView.w), 0.0, 1.0); c = mix(c, vec3(1.0), o); a = max(a, o); }
  color = vec4(c, a * mix(1.0, 0.22, vDim));
}`;

function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link");
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  return {
    program,
    view: uniform("uView"),
    screen: uniform("uScreen"),
    pass: uniform("uPass"),
    extra: uniform("uExtra"),
    light: uniform("uLight"),
  };
}

type Program = ReturnType<typeof compile>;

const LIGHT_WIDTH = 256;

export class Renderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly panel: Program;
  private readonly track: Program;
  private readonly place: Program;
  private readonly train: Program;
  private readonly trackArray: WebGLVertexArrayObject;
  private readonly placeArray: WebGLVertexArrayObject;
  private readonly trainArray: WebGLVertexArrayObject;
  private readonly trainBuffer: WebGLBuffer;
  private readonly lightTexture: WebGLTexture;
  private readonly segments: number;
  private readonly places: number;
  /** Light per section, 0 to 255. Write, then call `draw`. */
  readonly light: Uint8Array;
  private readonly lightRows: number;

  constructor(
    readonly canvas: HTMLCanvasElement,
    atlas: Atlas,
    traffic: Float32Array,
    maxTrains: number,
  ) {
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 fehlt");
    this.gl = gl;
    this.panel = compile(gl, PANEL_VERTEX, PANEL_FRAGMENT);
    this.track = compile(gl, TRACK_VERTEX, TRACK_FRAGMENT);
    this.place = compile(gl, PLACE_VERTEX, PLACE_FRAGMENT);
    this.train = compile(gl, TRAIN_VERTEX, TRAIN_FRAGMENT);

    const sections = atlas.sectionU.length;
    this.lightRows = Math.ceil(sections / LIGHT_WIDTH);
    this.light = new Uint8Array(LIGHT_WIDTH * this.lightRows);
    this.lightTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.lightTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, LIGHT_WIDTH, this.lightRows, 0, gl.RED, gl.UNSIGNED_BYTE, this.light);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    // Busy sections last, so they lie on top.
    const order = Array.from({ length: sections }, (_, s) => s).sort((a, b) => traffic[a]! - traffic[b]!);
    const points = atlas.shapeX.length - sections;
    const data = new Float32Array(points * 6);
    let at = 0;
    for (const s of order) {
      if (traffic[s]! <= 0) continue;
      for (let i = atlas.shapeFirst[s]! + 1; i < atlas.shapeFirst[s + 1]!; i++) {
        data.set([atlas.shapeX[i - 1]!, atlas.shapeY[i - 1]!, atlas.shapeX[i]!, atlas.shapeY[i]!, s, traffic[s]!], at);
        at += 6;
      }
    }
    this.segments = at / 6;
    this.trackArray = this.instanced(data.subarray(0, at), [
      [4, 0],
      [2, 16],
    ]).array;

    const top = Math.max(...atlas.weight);
    const placeData = new Float32Array(atlas.x.length * 3);
    for (let p = atlas.x.length - 1, i = 0; p >= 0; p--, i += 3) {
      placeData[i] = atlas.x[p]!;
      placeData[i + 1] = atlas.y[p]!;
      placeData[i + 2] = Math.sqrt(atlas.weight[p]! / top);
    }
    this.places = atlas.x.length;
    this.placeArray = this.instanced(placeData, [[3, 0]]).array;

    const trains = this.instanced(new Float32Array(maxTrains * STRIDE), [
      [2, 0],
      [4, 8],
    ]);
    this.trainArray = trains.array;
    this.trainBuffer = trains.buffer;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  private instanced(data: Float32Array, parts: [size: number, offset: number][]) {
    const gl = this.gl;
    const array = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    const stride = parts.reduce((sum, [size]) => sum + size * 4, 0);
    parts.forEach(([size, offset], location) => {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(location, 1);
    });
    gl.bindVertexArray(null);
    return { array, buffer };
  }

  resize(width: number, height: number, ratio: number): void {
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
  }

  draw(camera: Camera, ratio: number, trains: Float32Array, count: number, extra: boolean): void {
    const gl = this.gl;
    const { width, height } = this.canvas;
    gl.viewport(0, 0, width, height);
    const [focusX, focusY] = camera.toScreen(camera.x, camera.y);
    const bind = (p: Program) => {
      gl.useProgram(p.program);
      gl.uniform4f(p.view, camera.x, camera.y, camera.scale * ratio, ratio);
      gl.uniform4f(p.screen, width, height, focusX * ratio, height - focusY * ratio);
    };
    bind(this.panel);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindTexture(gl.TEXTURE_2D, this.lightTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LIGHT_WIDTH, this.lightRows, gl.RED, gl.UNSIGNED_BYTE, this.light);
    bind(this.track);
    gl.uniform1i(this.track.light, 0);
    gl.bindVertexArray(this.trackArray);
    for (const pass of [0, 1, 2]) {
      gl.uniform1f(this.track.pass, pass);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.segments);
    }

    bind(this.place);
    gl.bindVertexArray(this.placeArray);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.places);

    bind(this.train);
    gl.uniform1f(this.train.extra, extra ? 1 : 0);
    gl.bindVertexArray(this.trainArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trainBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, trains, 0, count * STRIDE);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
