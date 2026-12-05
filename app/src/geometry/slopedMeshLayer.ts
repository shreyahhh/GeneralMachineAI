import * as maplibregl from 'maplibre-gl';
import type { SlopedRoofMesh } from './slopedEnvelope';

// No textures, no per-vertex normals/lighting - just a height-based color
// gradient (dark low, light high) on the ROOF so its slope stays legible
// from directly above, where a lighting term alone wouldn't show it. Walls
// get a flat, non-height-dependent color instead of that same gradient: a
// wall quad's two top corners can have genuinely different heights (ข้อ 49's
// per-vertex cap), making the quad non-planar, and gradient-coloring it by
// per-vertex height then visibly creases along the diagonal where the quad
// is split into its two triangles - a real seam, confirmed by zooming into
// a rendered wall, not a hypothetical. a_isWall (0 = roof, 1 = wall) lets
// the fragment shader pick the right one; `flat` keeps it a single value
// per triangle so there's nothing to interpolate (and nothing to crease).
const VERTEX_SHADER = `#version 300 es
  uniform mat4 u_matrix;
  uniform float u_maxHeightM;
  in vec3 a_pos; // lng, lat already converted to mercator x/y, z = heightM already converted to mercator units
  in float a_heightM; // original (un-converted) height, for roof color only
  in float a_isWall; // 0 = roof vertex, 1 = wall vertex
  out float v_heightFrac;
  flat out float v_isWall;
  void main() {
    v_heightFrac = u_maxHeightM > 0.0 ? clamp(a_heightM / u_maxHeightM, 0.0, 1.0) : 0.0;
    v_isWall = a_isWall;
    gl_Position = u_matrix * vec4(a_pos, 1.0);
  }
`;

const FRAGMENT_SHADER = `#version 300 es
  precision mediump float;
  in float v_heightFrac;
  flat in float v_isWall;
  out vec4 outColor;
  void main() {
    vec3 roofColor = mix(vec3(0.13, 0.33, 0.57), vec3(0.28, 0.55, 0.78), v_heightFrac);
    vec3 wallColor = vec3(0.13, 0.33, 0.57);
    vec3 base = v_isWall > 0.5 ? wallColor : roofColor;
    // Fully opaque - a translucent massing (alpha < 1) always shows whatever
    // map content is underneath it, and that content changes completely with
    // zoom (different tile LOD, different buildings/labels nearby), so the
    // same intended color kept reading as a different apparent shade purely
    // from zooming in or out. Confirmed by sampling the actual rendered
    // pixels at three zoom levels with alpha=0.85 - the average building
    // color shifted by ~15-20 RGB units between the most and least zoomed-in
    // shots, with no change to any input (same design, same assumptions).
    // Opaque output has nothing left behind it to bleed through.
    outColor = vec4(base, 1.0);
  }
`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('createShader failed');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${log}`);
  }
  return shader;
}

/**
 * Renders a continuous sloped-roof mesh (built by buildSlopedRoofMesh) as a
 * MapLibre custom WebGL2 layer, mercator-only (no globe projection support
 * needed for this tool's flat, single-site map). Construction/first render
 * is wrapped by the caller (App.tsx) in a try/catch - any WebGL setup
 * failure (shader compile error, lost context) is treated the same as a
 * failed mesh build: fall back to the existing stepped fill-extrusion bands.
 *
 * setMesh() replaces the buffer contents in place rather than re-adding the
 * layer, so design/assumption changes update smoothly without the
 * add/remove-layer churn that would otherwise retrigger a style re-render.
 */
export class SlopedRoofLayer implements maplibregl.CustomLayerInterface {
  id: string;
  type = 'custom' as const;
  renderingMode = '3d' as const;

  private program: WebGLProgram | null = null;
  private posBuffer: WebGLBuffer | null = null;
  private heightBuffer: WebGLBuffer | null = null;
  private wallFlagBuffer: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private matrixLocation: WebGLUniformLocation | null = null;
  private maxHeightLocation: WebGLUniformLocation | null = null;
  private vertexCount = 0;
  private maxHeightM = 1;
  private gl: WebGL2RenderingContext | null = null;

  constructor(id: string) {
    this.id = id;
  }

  onAdd(_map: maplibregl.Map, gl: WebGL2RenderingContext) {
    this.gl = gl;
    const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram();
    if (!program) throw new Error('createProgram failed');
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(`Program link failed: ${log}`);
    }
    this.program = program;
    this.matrixLocation = gl.getUniformLocation(program, 'u_matrix');
    this.maxHeightLocation = gl.getUniformLocation(program, 'u_maxHeightM');

    this.vao = gl.createVertexArray();
    this.posBuffer = gl.createBuffer();
    this.heightBuffer = gl.createBuffer();
    this.wallFlagBuffer = gl.createBuffer();

    gl.bindVertexArray(this.vao);
    const posLoc = gl.getAttribLocation(program, 'a_pos');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 3, gl.FLOAT, false, 0, 0);

    const heightLoc = gl.getAttribLocation(program, 'a_heightM');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.heightBuffer);
    gl.enableVertexAttribArray(heightLoc);
    gl.vertexAttribPointer(heightLoc, 1, gl.FLOAT, false, 0, 0);

    const isWallLoc = gl.getAttribLocation(program, 'a_isWall');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.wallFlagBuffer);
    gl.enableVertexAttribArray(isWallLoc);
    gl.vertexAttribPointer(isWallLoc, 1, gl.FLOAT, false, 0, 0);

    gl.bindVertexArray(null);
  }

  onRemove(_map: maplibregl.Map, gl: WebGL2RenderingContext) {
    if (this.program) gl.deleteProgram(this.program);
    if (this.posBuffer) gl.deleteBuffer(this.posBuffer);
    if (this.heightBuffer) gl.deleteBuffer(this.heightBuffer);
    if (this.wallFlagBuffer) gl.deleteBuffer(this.wallFlagBuffer);
    if (this.vao) gl.deleteVertexArray(this.vao);
  }

  /**
   * Replaces the mesh(es) currently drawn, in one combined buffer. Each
   * mesh's own heights are already absolute (see buildSlopedRoofMesh's
   * baseHeightM) - e.g. Design B passes its podium and tower meshes
   * together here, the tower's already built with its walls starting at the
   * podium's own height rather than at 0.
   */
  setMeshes(meshes: SlopedRoofMesh[]) {
    const gl = this.gl;
    if (!gl || !this.posBuffer || !this.heightBuffer || !this.wallFlagBuffer || meshes.length === 0) {
      this.vertexCount = 0;
      return;
    }
    const vertexCount = meshes.reduce((sum, mesh) => sum + mesh.triangleCount * 3, 0);
    const positions = new Float32Array(vertexCount * 3);
    const heights = new Float32Array(vertexCount);
    const wallFlags = new Float32Array(vertexCount);
    let maxHeightM = 0;
    let v = 0;

    for (const mesh of meshes) {
      const count = mesh.triangleCount * 3;
      const roofVertexCount = mesh.roofTriangleCount * 3;
      for (let i = 0; i < count; i++) {
        const lng = mesh.positions[i * 3];
        const lat = mesh.positions[i * 3 + 1];
        const heightM = mesh.positions[i * 3 + 2];
        const merc = maplibregl.MercatorCoordinate.fromLngLat({ lng, lat }, heightM);
        positions[v * 3] = merc.x;
        positions[v * 3 + 1] = merc.y;
        positions[v * 3 + 2] = merc.z ?? 0;
        heights[v] = heightM;
        wallFlags[v] = i < roofVertexCount ? 0 : 1;
        if (heightM > maxHeightM) maxHeightM = heightM;
        v++;
      }
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.heightBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, heights, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.wallFlagBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, wallFlags, gl.DYNAMIC_DRAW);

    this.vertexCount = vertexCount;
    this.maxHeightM = Math.max(1, maxHeightM);
  }

  clear() {
    this.vertexCount = 0;
  }

  // Uses options.defaultProjectionData.mainMatrix, NOT the top-level
  // modelViewProjectionMatrix: the latter is calibrated for MapLibre's
  // internal per-tile pixel-space math, not for raw MercatorCoordinate
  // positions. mainMatrix (computed for the whole-world z=0 tile) is what
  // MapLibre's own docs specify for "simple custom layers that only support
  // mercator projection" - vertices fed the other matrix land outside the
  // clip volume and silently vanish (no GL error, nothing drawn).
  render(gl: WebGL2RenderingContext, options: { defaultProjectionData: { mainMatrix: ArrayLike<number> } }) {
    if (!this.program || !this.vao || this.vertexCount === 0) return;
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.matrixLocation, false, options.defaultProjectionData.mainMatrix as Float32Array);
    gl.uniform1f(this.maxHeightLocation, this.maxHeightM);
    gl.enable(gl.DEPTH_TEST);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, this.vertexCount);
    gl.bindVertexArray(null);
  }
}
